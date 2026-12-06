// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clampPan, coverScale, sourceRectForPan } from "./avatarCrop";

describe("avatar crop geometry", () => {
  it("cover scale fills the box through the longer ratio", () => {
    assert.equal(coverScale(400, 200, 256), 1.28); // landscape: the height binds
    assert.equal(coverScale(200, 400, 256), 1.28); // portrait: the width binds
    assert.equal(coverScale(512, 512, 256), 0.5);
    assert.equal(coverScale(0, 100, 256), 1);
  });

  it("pan is clamped to half the cover overflow, zero where the image fits exactly", () => {
    // 400×200 over a 256 box: displayed 512×256 — horizontal overflow 256, so ±128; vertical is pinned.
    assert.deepEqual(clampPan(500, 500, 400, 200, 256), { x: 128, y: 0 });
    assert.deepEqual(clampPan(-500, -500, 400, 200, 256), { x: -128, y: 0 });
    assert.deepEqual(clampPan(30, -10, 400, 200, 256), { x: 30, y: 0 });
    // Square image: nothing to move.
    assert.deepEqual(clampPan(50, 50, 512, 512, 256), { x: 0, y: 0 });
  });

  it("center pan reproduces the centered crop in source coordinates", () => {
    const rect = sourceRectForPan(400, 200, 256, 0, 0);
    assert.equal(rect.side, 200);
    assert.equal(rect.sx, 100); // (400 - 200) / 2
    assert.equal(rect.sy, 0);
  });

  it("panning maps the viewport offset into source coordinates", () => {
    // Dragging the image right (+128) moves the window to the source's left edge.
    const left = sourceRectForPan(400, 200, 256, 128, 0);
    assert.equal(left.sx, 0);
    assert.equal(left.side, 200);
    // Dragging left (-128) — the right edge.
    const right = sourceRectForPan(400, 200, 256, -128, 0);
    assert.equal(right.sx, 200);
    // 0.64 px of the source per viewport pixel: a half-window drag moves 128 / 1.28 = 100.
    const half = sourceRectForPan(400, 200, 256, 64, 0);
    assert.ok(Math.abs(half.sx - 50) < 1e-9);
  });

  it("a smaller square source covers the box by downscaling", () => {
    const rect = sourceRectForPan(512, 512, 256, 0, 0);
    // side is in source pixels: the whole 512×512 image is the crop.
    assert.equal(rect.side, 512);
    assert.equal(rect.sx, 0);
    assert.equal(rect.sy, 0);
  });
});
