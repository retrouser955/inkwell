import type { Document } from "./document";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HistoryEntry {
  layerId: number;
  rect: Rect;
  before: ImageData;
  after: ImageData;
}

interface StoredHistoryEntry extends HistoryEntry {
  bytes: number;
}

const MAX_HISTORY_ENTRIES = 50;
const MAX_HISTORY_BYTES = 200 * 1024 * 1024;

export class History {
  private readonly document: Document;
  private readonly onChange: () => void;
  private readonly entries: StoredHistoryEntry[] = [];
  private index = 0;
  private totalBytes = 0;

  constructor(document: Document, onChange: () => void) {
    this.document = document;
    this.onChange = onChange;
  }

  get canUndo(): boolean {
    return this.index > 0;
  }

  get canRedo(): boolean {
    return this.index < this.entries.length;
  }

  push(entry: HistoryEntry): void {
    if (entry.rect.width <= 0 || entry.rect.height <= 0) return;

    this.truncateRedo();

    const bytes =
      entry.before.data.byteLength + entry.after.data.byteLength;
    this.entries.push({ ...entry, bytes });
    this.index = this.entries.length;
    this.totalBytes += bytes;

    this.trim();

    this.onChange();
  }

  undo(): boolean {
    if (this.document.strokeActive || this.index === 0) return false;

    this.index--;
    const entry = this.entries[this.index];
    this.restore(entry, entry.before);
    this.onChange();
    return true;
  }

  redo(): boolean {
    if (
      this.document.strokeActive ||
      this.index >= this.entries.length
    ) {
      return false;
    }

    const entry = this.entries[this.index];
    this.restore(entry, entry.after);
    this.index++;
    this.onChange();
    return true;
  }

  private restore(entry: StoredHistoryEntry, image: ImageData): void {
    for (const layer of this.document.layers) {
      if (layer.id !== entry.layerId) continue;

      const context = layer.canvas.getContext("2d");
      if (!context) return;

      context.putImageData(image, entry.rect.x, entry.rect.y);
      return;
    }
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
