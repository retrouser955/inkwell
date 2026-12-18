/**
 * Tile helpers for collaborative pixel sync. Tiles are 128 px PNG patches
 * encoded with the browser's native OffscreenCanvas encoder and sent as
 * base64 in the room protocol.
 */

import type { Rect } from "$lib/engine/history";

export const TILE_SIZE = 128;

export function tileKey(layerId: string, tx: number, ty: number): string {
  return `${layerId}:${tx}:${ty}`;
}

export function clampDocRect(
  rect: Rect,
  docWidth: number,
  docHeight: number,
): Rect | null {
  const x = Math.max(0, Math.min(docWidth, Math.floor(rect.x)));
  const y = Math.max(0, Math.min(docHeight, Math.floor(rect.y)));
  const right = Math.max(0, Math.min(docWidth, Math.ceil(rect.x + rect.width)));
  const bottom = Math.max(
    0,
    Math.min(docHeight, Math.ceil(rect.y + rect.height)),
  );
  const width = right - x;
  const height = bottom - y;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

export function unionDocRect(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

export interface TileRange {
  tx0: number;
  ty0: number;
  tx1: number;
  ty1: number;
}

export function tileRange(
  rect: Rect,
  docWidth: number,
  docHeight: number,
): TileRange | null {
  const clamped = clampDocRect(rect, docWidth, docHeight);
  if (!clamped) return null;
  return {
    tx0: Math.floor(clamped.x / TILE_SIZE),
    ty0: Math.floor(clamped.y / TILE_SIZE),
    tx1: Math.floor((clamped.x + clamped.width - 1) / TILE_SIZE),
    ty1: Math.floor((clamped.y + clamped.height - 1) / TILE_SIZE),
  };
}

/** Reused offscreen scratch canvas for tile PNG encoding. */
export class TileEncoder {
  private canvas: OffscreenCanvas | null = null;
  private context: OffscreenCanvasRenderingContext2D | null = null;

  async encode(
    source: OffscreenCanvas,
    tx: number,
    ty: number,
    docWidth: number,
    docHeight: number,
  ): Promise<Uint8Array> {
    const sx = tx * TILE_SIZE;
    const sy = ty * TILE_SIZE;
    const width = Math.min(TILE_SIZE, docWidth - sx);
    const height = Math.min(TILE_SIZE, docHeight - sy);
    if (width <= 0 || height <= 0) {
      throw new Error("Tile is outside the document.");
    }

    if (
      !this.canvas ||
      !this.context ||
      this.canvas.width !== width ||
      this.canvas.height !== height
    ) {
      this.canvas = new OffscreenCanvas(width, height);
      this.context = this.canvas.getContext("2d");
      if (!this.context) {
        throw new Error("Could not create a tile encoding context.");
      }
    }

    const context = this.context;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.clearRect(0, 0, width, height);
    context.drawImage(source, sx, sy, width, height, 0, 0, width, height);
    context.restore();

    const blob = await this.canvas.convertToBlob({ type: "image/png" });
    return new Uint8Array(await blob.arrayBuffer());
  }

  dispose(): void {
    if (this.canvas) {
      this.canvas.width = 1;
      this.canvas.height = 1;
      this.canvas = null;
      this.context = null;
    }
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const end = Math.min(bytes.length, offset + chunkSize);
    let chunk = "";
    for (let i = offset; i < end; i++) {
      chunk += String.fromCharCode(bytes[i]);
    }
    binary += chunk;
  }
  return btoa(binary);
}

export function base64ToBytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
