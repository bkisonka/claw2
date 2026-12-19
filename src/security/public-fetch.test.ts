// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

/**
 * Run: npx tsx src/security/public-fetch.test.ts
 *
 * The redirect loop of fetchPublic, driven by a scripted fetch (0.4.0):
 * a live two-hop test is impossible without a public address — loopback is
 * refused by the guard itself. The scripted fetch proves what the loop does
 * at every hop: the literal-IP check re-runs per hop (a private hop-2 is
 * blocked), non-http(s) targets are refused, and the hop count is bounded.
 */
import assert from "node:assert/strict";
import type { UndiciRequestInit, UndiciResponse } from "undici";
import { describe, expect, it } from "vitest";
import { assertPublicIpLiteral, fetchPublic } from "./public-fetch.js";

interface ScriptedResponse {
  status: number;
  headers: { get(name: string): string | null };
  body: null;
}

function respond(status: number, location?: string): ScriptedResponse {
  return { status, headers: { get: (name) => (name.toLowerCase() === "location" ? (location ?? null) : null) }, body: null };
}

/** A scripted fetch: answers each requested URL from the map, records the hops. */
function scriptRedirects(routes: Record<string, ScriptedResponse>) {
  const hops: string[] = [];
  const fetchImpl = (url: string, _init?: UndiciRequestInit) => {
    hops.push(url);
    const route = routes[url];
    if (!route) throw new Error(`no script for ${url}`);
    return Promise.resolve(route as unknown as UndiciResponse);
  };
  return { hops, fetchImpl };
}

const PUBLIC_200 = respond(200);
const PUBLIC_URL = "https://provider.example.com/v1/models";

describe("assertPublicIpLiteral", () => {
  it("accepts public addresses and hostnames, refuses private and loopback literals", () => {
    assertPublicIpLiteral("https://provider.example.com/v1/models");
    assertPublicIpLiteral("https://93.184.216.34/v1/models");
    expect(() => assertPublicIpLiteral("http://127.0.0.1:9200/models")).toThrow(/private or internal/);
    expect(() => assertPublicIpLiteral("http://[::1]:9200/models")).toThrow(/private or internal/);
    expect(() => assertPublicIpLiteral("http://10.0.0.5/models")).toThrow(/private or internal/);
    expect(() => assertPublicIpLiteral("http://169.254.169.254/latest/meta-data")).toThrow(/private or internal/);
    // IPv6 literals: WHATWG keeps the hostname bracketed — the check must
    // strip the brackets before isIP, or the private loopback slips through.
    expect(() => assertPublicIpLiteral("http://[::1]:9200/models")).toThrow(/private or internal/);
    expect(() => assertPublicIpLiteral("http://[::ffff:127.0.0.1]/models")).toThrow(/private or internal/);
    assertPublicIpLiteral("https://[2606:2800:220:1:248:1893:25c8:1946]/v1/models");
  });
});

describe("fetchPublic redirect loop", () => {
  it("returns the final response of a public chain", async () => {
    const { hops, fetchImpl } = scriptRedirects({
      [PUBLIC_URL]: respond(302, "https://mirror.example.com/v1/models"),
      "https://mirror.example.com/v1/models": PUBLIC_200,
    });
    const res = await fetchPublic(PUBLIC_URL, undefined, { fetchImpl });
    expect(res.status).toBe(200);
    expect(hops).toEqual([PUBLIC_URL, "https://mirror.example.com/v1/models"]);
  });

  it("blocks a private IP literal on the second hop", async () => {
    const { fetchImpl } = scriptRedirects({
      [PUBLIC_URL]: respond(302, "http://127.0.0.1:9200/models"),
    });
    await expect(fetchPublic(PUBLIC_URL, undefined, { fetchImpl })).rejects.toThrow(/private or internal/);
  });

  it("blocks a private IP literal on the first hop before any request", async () => {
    const fetchImpl = () => {
      throw new Error("must not be called");
    };
    await expect(fetchPublic("http://10.0.0.5/v1/models", undefined, { fetchImpl })).rejects.toThrow(/private or internal/);
  });

  it("refuses non-http(s) redirect targets", async () => {
    const { fetchImpl } = scriptRedirects({
      [PUBLIC_URL]: respond(302, "file:///etc/passwd"),
    });
    await expect(fetchPublic(PUBLIC_URL, undefined, { fetchImpl })).rejects.toThrow(/only http and https/);
  });

  it("bounds the redirect count", async () => {
    const flip = (url: string) => (url.includes("a.example.com") ? "https://b.example.com/x" : "https://a.example.com/x");
    const fetchImpl = (url: string) => Promise.resolve(respond(302, flip(url)) as unknown as UndiciResponse);
    await expect(fetchPublic("https://a.example.com/x", undefined, { fetchImpl })).rejects.toThrow(/too many redirects/);
  });

  it("treats a 3xx without location as the final response", async () => {
    const { fetchImpl } = scriptRedirects({
      [PUBLIC_URL]: respond(304),
    });
    const res = await fetchPublic(PUBLIC_URL, undefined, { fetchImpl });
    expect(res.status).toBe(304);
  });
});
