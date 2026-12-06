// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

// Runs under `node --test` in CI like the sibling lib tests: node:assert +
// node:test describe/it, no test-framework imports.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assistantToolKind, resolveAssistantPhase } from "./assistantPhase";

describe("assistantToolKind", () => {
  it("maps the tool vocabulary onto five legible kinds", () => {
    assert.equal(assistantToolKind("read"), "files");
    assert.equal(assistantToolKind("list_dir"), "files");
    assert.equal(assistantToolKind("edit"), "files");
    assert.equal(assistantToolKind("write"), "files");
    assert.equal(assistantToolKind("web_fetch"), "web");
    assert.equal(assistantToolKind("search"), "web");
    assert.equal(assistantToolKind("open_browser"), "web");
    assert.equal(assistantToolKind("read_browser_page"), "web");
    assert.equal(assistantToolKind("generate_image"), "media");
    assert.equal(assistantToolKind("phone_call"), "media");
    assert.equal(assistantToolKind("remember"), "knowledge");
    assert.equal(assistantToolKind("memory_search"), "knowledge");
    assert.equal(assistantToolKind("chronicle_remember"), "knowledge");
    assert.equal(assistantToolKind("transcript_read"), "knowledge");
    assert.equal(assistantToolKind("tasks_list"), "knowledge");
    assert.equal(assistantToolKind("run_agent"), "agent");
    assert.equal(assistantToolKind("code_skill"), "agent");
  });

  it("falls back to default for an unknown tool", () => {
    assert.equal(assistantToolKind("something_new"), "default");
    assert.equal(assistantToolKind(""), "default");
  });
});

describe("resolveAssistantPhase", () => {
  it("is idle when nothing runs", () => {
    assert.deepEqual(resolveAssistantPhase({ busy: false }), { phase: "idle" });
    assert.deepEqual(
      resolveAssistantPhase({ busy: false, streamingContent: "text", tools: [{ type: "start", name: "read" }] }),
      { phase: "idle" }
    );
  });

  it("is thinking while the turn runs but nothing shows yet", () => {
    assert.deepEqual(resolveAssistantPhase({ busy: true }), { phase: "thinking" });
    assert.deepEqual(resolveAssistantPhase({ busy: true, streamingContent: "" }), { phase: "thinking" });
  });

  it("is tool while a started step has not ended, with the kind of that tool", () => {
    assert.deepEqual(
      resolveAssistantPhase({
        busy: true,
        streamingContent: "partial text",
        tools: [
          { type: "start", name: "read" },
          { type: "end", name: "read" },
          { type: "start", name: "web_fetch" },
        ],
      }),
      { phase: "tool", toolKind: "web" }
    );
    assert.deepEqual(
      resolveAssistantPhase({ busy: true, tools: [{ type: "start", name: "list_dir" }] }),
      { phase: "tool", toolKind: "files" }
    );
  });

  it("is answer once visible text streams and no tool runs", () => {
    assert.deepEqual(
      resolveAssistantPhase({
        busy: true,
        streamingContent: "Отлично,",
        tools: [{ type: "end", name: "read" }],
      }),
      { phase: "answer" }
    );
    assert.deepEqual(resolveAssistantPhase({ busy: true, streamingContent: "   " }), { phase: "thinking" });
  });
});
