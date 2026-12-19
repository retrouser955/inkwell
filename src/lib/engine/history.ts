import type { Document } from "./document";
import { markLayerDirty } from "./layer";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HistoryEntry {
  readonly label: string;
  readonly bytes: number;
  undo(): void;
  redo(): void;
}

const MAX_HISTORY_ENTRIES = 50;
const MAX_HISTORY_BYTES = 200 * 1024 * 1024;

export class History {
  private readonly document: Document;
  private readonly onChange: () => void;
  private readonly entries: HistoryEntry[] = [];
  private index = 0;
  private totalBytes = 0;

  constructor(document: Document, onChange: () => void) {
    this.document = document;
    this.onChange = onChange;
    document.attachHistory(this);
  }

  get canUndo(): boolean {
    return this.index > 0;
  }

  get canRedo(): boolean {
    return this.index < this.entries.length;
  }

  push(entry: HistoryEntry): void {
    this.truncateRedo();

    this.entries.push(entry);
    this.index = this.entries.length;
    this.totalBytes += entry.bytes;

    this.trim();

    this.onChange();
  }

  undo(): boolean {
    if (
      this.document.strokeActive ||
      this.document.floatingSelection !== null ||
      this.index === 0
    ) {
      return false;
    }

    this.entries[this.index - 1].undo();
    this.index--;
    this.document.emitChange();
    this.onChange();
    return true;
  }

  redo(): boolean {
    if (
      this.document.strokeActive ||
      this.document.floatingSelection !== null ||
      this.index >= this.entries.length
    ) {
      return false;
    }

    this.entries[this.index].redo();
    this.index++;
    this.document.emitChange();
    this.onChange();
    return true;
  }

  private truncateRedo(): void {
    if (this.index >= this.entries.length) return;

    for (let i = this.index; i < this.entries.length; i++) {
      this.totalBytes -= this.entries[i].bytes;
    }
    this.entries.length = this.index;
  }

  private trim(): void {
    while (
      this.entries.length > MAX_HISTORY_ENTRIES ||
      this.totalBytes > MAX_HISTORY_BYTES
    ) {
      const removed = this.entries.shift();
      if (!removed) return;

      this.totalBytes -= removed.bytes;
      if (this.index > 0) this.index--;
    }
  }
}

/** Pixel snapshot of the dirty rectangle a stroke painted. */
export class StrokeEntry implements HistoryEntry {
  readonly label = "Stroke";
  readonly bytes: number;
  private readonly document: Document;
  private readonly layerId: string;
  private readonly rect: Rect;
  private readonly before: ImageData;
  private after: ImageData | null;

  constructor(
    document: Document,
    layerId: string,
    rect: Rect,
    before: ImageData,
    after: ImageData | null = null,
  ) {
    this.document = document;
    this.layerId = layerId;
    // Callers often pass a scratch rectangle reused by later strokes; keep an
    // independent copy so undo/redo always restore the committed region.
    this.rect = {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
    this.before = before;
    this.after = after;
    // The after snapshot is captured lazily on first undo. Account for both
    // snapshots up front so the history cap stays conservative.
    this.bytes = before.data.byteLength * 2;
  }

  undo(): void {
    if (this.after === null) {
      const layer = this.document.getLayer(this.layerId);
      const context = layer?.canvas.getContext("2d");
      if (context) {
        this.after = context.getImageData(
          this.rect.x,
          this.rect.y,
          this.rect.width,
          this.rect.height,
        );
      }
    }
    this.restore(this.before);
  }

  redo(): void {
    if (this.after !== null) this.restore(this.after);
  }

  private restore(image: ImageData): void {
    const layer = this.document.getLayer(this.layerId);
    const context = layer?.canvas.getContext("2d");
    if (!layer || !context) return;

    context.putImageData(image, this.rect.x, this.rect.y);
    markLayerDirty(layer);
    this.document.notifyPixelsChanged(this.layerId, this.rect);
  }
}
