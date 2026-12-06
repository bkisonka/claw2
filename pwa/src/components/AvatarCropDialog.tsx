// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Vitaliy Bondar

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { clampPan, coverScale, sourceRectForPan } from "../lib/avatarCrop";

/** The circular viewport the photo is positioned in (CSS px). The stored
 * avatar is the square this circle shows, downscaled to OUT px. */
const VIEW = 280;
const OUT = 256;

async function bitmapToDataUrl(bitmap: ImageBitmap, pan: { x: number; y: number }): Promise<string | null> {
  const canvas = document.createElement("canvas");
  canvas.width = OUT;
  canvas.height = OUT;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const rect = sourceRectForPan(bitmap.width, bitmap.height, VIEW, pan.x, pan.y);
  ctx.drawImage(bitmap, rect.sx, rect.sy, rect.side, rect.side, 0, 0, OUT, OUT);
  const blob =
    (await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.85))) ??
    (await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85)));
  if (!blob) return null;
  return await new Promise<string | null>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? "") || null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

interface AvatarCropDialogProps {
  file: File;
  onCancel: () => void;
  onConfirm: (dataUrl: string) => void;
}

/** Photo-avatar picker: the upload is cover-fitted into a circle and the
 * user drags it to choose what stays inside; the visible square is stored. */
export function AvatarCropDialog({ file, onCancel, onConfirm }: AvatarCropDialogProps) {
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const [badFile, setBadFile] = useState(false);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [saving, setSaving] = useState(false);
  const dragRef = useRef<{ px: number; py: number; baseX: number; baseY: number } | null>(null);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    createImageBitmap(file)
      .then((bm) => {
        if (cancelled) bm.close();
        else setBitmap(bm);
      })
      .catch(() => setBadFile(true));
    return () => {
      cancelled = true;
    };
  }, [file]);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [onCancel]);

  const scale = bitmap ? coverScale(bitmap.width, bitmap.height, VIEW) : 1;
  const dw = bitmap ? Math.ceil(bitmap.width * scale) : 0;
  const dh = bitmap ? Math.ceil(bitmap.height * scale) : 0;
  const offset = bitmap ? clampPan(pan.x, pan.y, bitmap.width, bitmap.height, VIEW) : { x: 0, y: 0 };
  const left = bitmap ? (VIEW - dw) / 2 + offset.x : 0;
  const top = bitmap ? (VIEW - dh) / 2 + offset.y : 0;

  const confirm = async () => {
    if (!bitmap || saving) return;
    setSaving(true);
    try {
      const dataUrl = await bitmapToDataUrl(bitmap, offset);
      if (dataUrl) onConfirm(dataUrl);
      else setBadFile(true);
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="avatar-crop-backdrop" onClick={onCancel} role="presentation">
      <div
        className="avatar-crop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="avatar-crop-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="avatar-crop-title" className="avatar-crop-title">
          Разместите фото
        </h3>
        {badFile ? (
          <p className="avatar-crop-hint">Файл не получилось прочитать как картинку. Нужен PNG, JPEG, WebP или GIF.</p>
        ) : (
          <>
            <div
              className="avatar-crop-viewport"
              style={{ width: VIEW, height: VIEW }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                dragRef.current = { px: e.clientX, py: e.clientY, baseX: offset.x, baseY: offset.y };
              }}
              onPointerMove={(e) => {
                const drag = dragRef.current;
                if (!drag || !bitmap) return;
                setPan(
                  clampPan(drag.baseX + e.clientX - drag.px, drag.baseY + e.clientY - drag.py, bitmap.width, bitmap.height, VIEW)
                );
              }}
              onPointerUp={() => {
                dragRef.current = null;
              }}
              onPointerCancel={() => {
                dragRef.current = null;
              }}
            >
              {bitmap && objectUrl ? (
                <img
                  className="avatar-crop-img"
                  src={objectUrl}
                  width={dw}
                  height={dh}
                  style={{ left, top }}
                  alt=""
                  draggable={false}
                />
              ) : null}
            </div>
            <p className="avatar-crop-hint">Перетащите фото, чтобы выбрать, что останется в кружке.</p>
          </>
        )}
        <div className="avatar-crop-actions">
          <button type="button" className="settings-btn" onClick={onCancel}>
            Отмена
          </button>
          {!badFile ? (
            <button type="button" className="settings-btn settings-btn--primary" disabled={!bitmap || saving} onClick={() => void confirm()}>
              {saving ? "Сохранение…" : "Сохранить"}
            </button>
          ) : null}
        </div>
      </div>
    </div>,
    document.body
  );
}
