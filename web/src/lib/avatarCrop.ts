// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

/**
 * Geometry for the avatar crop picker: the photo is scaled to cover a
 * square viewport, the user pans it, and the visible square becomes the
 * stored avatar. Pure math — no DOM.
 */

/** The scale that makes a source image cover a square box entirely. */
export function coverScale(imgW: number, imgH: number, box: number): number {
  if (imgW <= 0 || imgH <= 0 || box <= 0) return 1;
  return Math.max(box / imgW, box / imgH);
}

/**
 * Clamp the pan offset (in viewport pixels) so the image still covers the
 * box: with a cover-fitted image centered on the box, both axes allow the
 * same symmetric range ±(overflow / 2); a fully fitting image is pinned.
 */
export function clampPan(
  panX: number,
  panY: number,
  imgW: number,
  imgH: number,
  box: number
): { x: number; y: number } {
  const scale = coverScale(imgW, imgH, box);
  const limX = Math.max(0, (imgW * scale - box) / 2);
  const limY = Math.max(0, (imgH * scale - box) / 2);
  const clamp = (value: number, limit: number): number =>
    limit === 0 ? 0 : Math.max(-limit, Math.min(limit, value));
  return { x: clamp(panX, limX), y: clamp(panY, limY) };
}

/**
 * The source-image rectangle the box currently shows, in source pixels:
 * feed it straight into `drawImage(bitmap, sx, sy, side, side, 0, 0, out, out)`
 * where `out` is the stored-avatar side.
 */
export function sourceRectForPan(
  imgW: number,
  imgH: number,
  box: number,
  panX: number,
  panY: number
): { sx: number; sy: number; side: number } {
  const scale = coverScale(imgW, imgH, box);
  const x0 = (box - imgW * scale) / 2 + panX;
  const y0 = (box - imgH * scale) / 2 + panY;
  const side = box / scale;
  const sx = Math.min(Math.max(-x0 / scale, 0), Math.max(0, imgW - side));
  const sy = Math.min(Math.max(-y0 / scale, 0), Math.max(0, imgH - side));
  return { sx, sy, side };
}
