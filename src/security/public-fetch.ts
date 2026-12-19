// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

/**
 * Undici fetch with a connect-time SSRF guard: a custom DNS lookup refuses to
 * hand the socket any loopback/private/link-local address. This closes the
 * TOCTOU window of the pre-fetch check — a hostile DNS server that answers a
 * private address at connect time (after passing the pre-check with a public
 * answer) is stopped here, because the socket opens only to a vetted IP.
 */
import { Agent, fetch as undiciFetch } from "undici";
import type { RequestInit as UndiciRequestInit, Response as UndiciResponse } from "undici";
import { isIP } from "node:net";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isPublicAddress } from "./url-guard.js";

function guardedLookup(
  hostname: string,
  options: { family?: number | string; all?: boolean },
  callback: (err: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void
): void {
  const family = typeof options?.family === "number" ? options.family : 0;
  dnsLookup(
    hostname,
    { family: family === 4 || family === 6 ? family : 0, all: true, verbatim: true },
    (err, addresses) => {
      if (err) return callback(err);
      const list = Array.isArray(addresses) ? addresses : addresses ? [addresses] : [];
      const public_ = list.filter((a) => isPublicAddress(a.address));
      if (public_.length === 0) {
        return callback(
          Object.assign(
            new Error(`blocked: ${hostname} resolves only to private or internal addresses`),
            { code: "ESSRFBLOCKED" }
          )
        );
      }
      if (options?.all) {
        callback(null, public_ as LookupAddress[]);
      } else {
        callback(null, public_[0].address, public_[0].family);
      }
    }
  );
}

const guardedAgent = new Agent({
  connect: {
    timeout: 15_000,
    // undici passes connect options to net.connect; `lookup` is invoked at
    // socket-open time with the host the client is about to resolve.
    lookup: guardedLookup as never,
  },
});

const MAX_REDIRECTS = 5;

export function assertPublicIpLiteral(url: string): void {
  // IP literals bypass DNS (and therefore the lookup hook): check them here.
  // For hostnames the guarded lookup below is the connect-time gate.
  // The hostname comes from URL parsing (canonical): WHATWG turns hex/octal
  // IPv4 forms like 0x7f000001 into "127.0.0.1", so isIP() cannot be fooled
  // by exotic literals that would skip DNS and the lookup hook entirely.
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    /* let undici produce its own error */
  }
  // WHATWG keeps IPv6 hostnames bracketed ("[::1]") — isIP sees a plain
  // address only after the brackets come off. Without this, an IPv6 literal
  // slipped past the literal check entirely (the test suite caught it).
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIP(bare) !== 0 && !isPublicAddress(bare)) {
    throw Object.assign(new Error(`blocked: private or internal address (${bare})`), {
      code: "ESSRFBLOCKED",
    });
  }
}

/**
 * fetch() whose sockets can only open to public addresses. Redirects are
 * followed by this loop — never by undici internally — so every hop passes
 * the same literal-IP check (and hostname hops still go through the guarded
 * DNS lookup at connect time). Callers that manage redirects themselves pass
 * redirect: "manual" and get the raw 3xx response back.
 */
/** Injection point for the redirect-loop unit tests: production uses the
 * guarded undici fetch; tests substitute a scripted fetch to drive hops. */
export interface FetchPublicDeps {
  fetchImpl: (url: string, init?: UndiciRequestInit) => Promise<UndiciResponse>;
}

export async function fetchPublic(
  url: string,
  init?: UndiciRequestInit,
  deps?: FetchPublicDeps
): Promise<UndiciResponse> {
  const fetchImpl = deps?.fetchImpl ?? undiciFetch;
  const requested = (init?.redirect as string | undefined) ?? "follow";
  assertPublicIpLiteral(url);
  if (requested !== "follow") {
    return fetchImpl(url, { ...init, dispatcher: guardedAgent } as UndiciRequestInit);
  }
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertPublicIpLiteral(current);
    const res = await fetchImpl(current, { ...init, redirect: "manual", dispatcher: guardedAgent } as UndiciRequestInit);
    if (res.status < 300 || res.status >= 400) return res;
    const loc = res.headers.get("location");
    if (!loc) return res;
    void res.body?.cancel().catch(() => {});
    let next: URL;
    try {
      next = new URL(loc, current);
    } catch {
      return res;
    }
    if (next.protocol !== "http:" && next.protocol !== "https:") {
      throw Object.assign(new Error("blocked: only http and https redirect targets allowed"), {
        code: "ESSRFBLOCKED",
      });
    }
    current = next.toString();
  }
  throw Object.assign(new Error(`too many redirects (max ${MAX_REDIRECTS})`), { code: "ESSRFBLOCKED" });
}
