/**
 * Floating reference windows. UI-only state: references are DOM overlays and
 * never touch the document, history, layers, or exports. Each window keeps its
 * own bitmap and view transform; the original Blob is kept so the image can be
 * imported to a layer (and later persisted).
 */

import { decodeImageBitmap } from "$lib/engine/imageDecode";
import type {
  ReferenceFileEntry,
  ReferenceSaveItem,
} from "$lib/engine/references/format";

export interface Reference {
  id: string;
  name: string;
  bitmap: ImageBitmap;
  blob: Blob;
  /** Window rect in CSS pixels, including the header strip. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Image transform inside the window: scale and pan in CSS pixels. */
  viewZoom: number;
  viewPanX: number;
  viewPanY: number;
  /** 0.1..1, applies to the image only. */
  opacity: number;
  flipX: boolean;
  grayscale: boolean;
  /** Windows refuse to move or resize while locked. */
  locked: boolean;
  minimized: boolean;
  /** Stacking order; higher is closer to the front. */
  z: number;
}

export const REFERENCE_MAX_COUNT = 4;
export const REFERENCE_HEADER_HEIGHT = 44;
export const REFERENCE_TAB_HEIGHT = 44;
export const REFERENCE_MIN_WIDTH = 160;
export const REFERENCE_MIN_HEIGHT = 120;
export const REFERENCE_MIN_ZOOM = 0.02;
export const REFERENCE_MAX_ZOOM = 16;

const DEFAULT_WIDTH = 280;
const MAX_DEFAULT_HEIGHT = 360;
const STAGGER = 24;
const MARGIN = 12;
/** Keep the header clear of the top bar. */
const TOP_INSET = 56;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

function viewportWidth(): number {
  return typeof window === "undefined" ? 1280 : window.innerWidth;
}

function viewportHeight(): number {
  return typeof window === "undefined" ? 800 : window.innerHeight;
}

export class ReferenceState {
  items = $state<Reference[]>([]);
  /** Hides every window without removing it. */
  hidden = $state(false);
  /** Bumped on every user-visible change so the page can debounce saving. */
  revision = $state(0);

  private onNotice: ((message: string) => void) | null = null;
  private nextZ = 1;
  private pendingAdds = 0;

  get count(): number {
    return this.items.length;
  }

  get canAdd(): boolean {
    return this.items.length + this.pendingAdds < REFERENCE_MAX_COUNT;
  }

  setNoticeHandler(handler: (message: string) => void): void {
    this.onNotice = handler;
  }

  /** Decodes the file and opens a new window, or reports why it could not. */
  async add(file: File): Promise<Reference | null> {
    if (!this.canAdd) {
      this.onNotice?.(`Reference limit reached (${REFERENCE_MAX_COUNT})`);
      return null;
    }

    this.pendingAdds++;

    try {
      const bitmap = await decodeImageBitmap(file);

      // Another import may have filled the last slot while decoding.
      if (this.items.length >= REFERENCE_MAX_COUNT) {
        bitmap.close();
        this.onNotice?.(`Reference limit reached (${REFERENCE_MAX_COUNT})`);
        return null;
      }

      const reference: Reference = {
        id: crypto.randomUUID(),
        name: file.name.trim() || "Reference",
        bitmap,
        blob: file,
        ...this.defaultRect(bitmap, this.items.length),
        viewZoom: 1,
        viewPanX: 0,
        viewPanY: 0,
        opacity: 1,
        flipX: false,
        grayscale: false,
        locked: false,
        minimized: false,
        z: this.nextZ++,
      };

      this.items.push(reference);
      const inserted = this.items[this.items.length - 1];
      this.fitReference(inserted);
      this.clampRect(inserted);
      this.hidden = false;
      this.touch();
      return inserted;
    } catch (error) {
      this.onNotice?.(
        error instanceof Error ? error.message : "Could not read image",
      );
      return null;
    } finally {
      this.pendingAdds--;
    }
  }

  remove(id: string): void {
    const index = this.items.findIndex((item) => item.id === id);
    if (index < 0) return;

    this.items[index].bitmap.close();
    this.items.splice(index, 1);
    this.touch();
  }

  bringToFront(id: string): void {
    const reference = this.find(id);
    if (!reference) return;

    let topZ = 0;
    for (const item of this.items) {
      if (item.z > topZ) topZ = item.z;
    }
    if (reference.z === topZ) return;

    reference.z = this.nextZ++;
    if (this.nextZ > 1_000_000) this.renormalizeZ();
    this.touch();
  }

  update(id: string, partial: Partial<Reference>): void {
    const reference = this.find(id);
    if (!reference) return;

    Object.assign(reference, partial);
    reference.opacity = clamp(reference.opacity, 0.1, 1);
    if (partial.viewZoom !== undefined) {
      reference.viewZoom = clamp(
        reference.viewZoom,
        REFERENCE_MIN_ZOOM,
        REFERENCE_MAX_ZOOM,
      );
    }
    this.clampRect(reference);
    this.touch();
  }

  /** Fits the image inside its window and centers it. */
  fit(id: string): void {
    const reference = this.find(id);
    if (!reference) return;
    this.fitReference(reference);
    this.touch();
  }

  /** Toggles the top-bar hide-all switch. */
  toggleHidden(): void {
    this.hidden = !this.hidden;
  }

  /** Re-clamps every window, e.g. after a resize or rotation. */
  clampAll(): void {
    for (const reference of this.items) {
      this.clampRect(reference);
    }
  }

  /**
   * Restores saved windows. A missing or corrupt image is skipped with a
   * console warning; it never fails the project load. Restoring does not bump
   * `revision`, so loading never schedules a save.
   */
  async restore(entries: readonly ReferenceFileEntry[]): Promise<void> {
    for (const entry of entries) {
      if (this.items.length >= REFERENCE_MAX_COUNT) {
        console.warn(
          `[references] Ignoring saved references beyond the ${REFERENCE_MAX_COUNT}-window limit.`,
        );
        break;
      }

      try {
        const bitmap = await decodeImageBitmap(entry.blob);
        const meta = entry.meta;

        this.items.push({
          id: meta.id,
          name: meta.name,
          bitmap,
          blob: entry.blob,
          x: meta.x,
          y: meta.y,
          w: meta.w,
          h: meta.h,
          viewZoom: clamp(
            meta.viewZoom,
            REFERENCE_MIN_ZOOM,
            REFERENCE_MAX_ZOOM,
          ),
          viewPanX: meta.viewPanX,
          viewPanY: meta.viewPanY,
          opacity: clamp(meta.opacity, 0.1, 1),
          flipX: meta.flipX,
          grayscale: meta.grayscale,
          locked: meta.locked,
          minimized: meta.minimized,
          z: meta.z,
        });
      } catch (error) {
        console.warn(
          `[references] Skipping restored reference "${entry.meta.name}":`,
          error,
        );
      }
    }

    this.clampAll();
    this.hidden = false;

    this.nextZ = 1;
    for (const reference of this.items) {
      if (reference.z >= this.nextZ) this.nextZ = reference.z + 1;
    }
  }

  /** Snapshot handed to the storage layer after a debounce. */
  toSaveItems(): ReferenceSaveItem[] {
    const items: ReferenceSaveItem[] = [];

    for (const reference of this.items) {
      items.push({
        id: reference.id,
        name: reference.name,
        blob: reference.blob,
        x: reference.x,
        y: reference.y,
        w: reference.w,
        h: reference.h,
        viewZoom: reference.viewZoom,
        viewPanX: reference.viewPanX,
        viewPanY: reference.viewPanY,
        opacity: reference.opacity,
        flipX: reference.flipX,
        grayscale: reference.grayscale,
        locked: reference.locked,
        minimized: reference.minimized,
        z: reference.z,
      });
    }

    return items;
  }

  /** Drops every window and releases its bitmap. */
  clear(): void {
    for (const reference of this.items) {
      reference.bitmap.close();
    }
    this.items = [];
    this.hidden = false;
    this.nextZ = 1;
  }

  private touch(): void {
    this.revision++;
  }

  private find(id: string): Reference | undefined {
    return this.items.find((item) => item.id === id);
  }

  /** Top-right placement, cascading by 24 px for each open window. */
  private defaultRect(
    bitmap: ImageBitmap,
    index: number,
  ): Pick<Reference, "x" | "y" | "w" | "h"> {
    const w = DEFAULT_WIDTH;
    const aspect = bitmap.height / Math.max(1, bitmap.width);
    const h = clamp(
      Math.round(w * aspect) + REFERENCE_HEADER_HEIGHT,
      REFERENCE_MIN_HEIGHT,
      MAX_DEFAULT_HEIGHT,
    );
    const offset = (index % REFERENCE_MAX_COUNT) * STAGGER;

    return {
      x: viewportWidth() - w - MARGIN - offset,
      y: TOP_INSET + MARGIN + offset,
      w,
      h,
    };
  }

  private fitReference(reference: Reference): void {
    const width = Math.max(1, reference.w);
    const height = Math.max(
      1,
      reference.h - REFERENCE_HEADER_HEIGHT,
    );
    const zoom = Math.min(
      width / reference.bitmap.width,
      height / reference.bitmap.height,
    );

    reference.viewZoom = clamp(
      zoom,
      REFERENCE_MIN_ZOOM,
      REFERENCE_MAX_ZOOM,
    );
    reference.viewPanX = 0;
    reference.viewPanY = 0;
  }

  private clampRect(reference: Reference): void {
    const vw = viewportWidth();
    const vh = viewportHeight();

    reference.w = clamp(
      reference.w,
      Math.min(REFERENCE_MIN_WIDTH, vw),
      vw,
    );
    reference.h = clamp(
      reference.h,
      Math.min(REFERENCE_MIN_HEIGHT, vh),
      vh,
    );

    const effectiveHeight = reference.minimized
      ? Math.min(REFERENCE_TAB_HEIGHT, vh)
      : reference.h;
    const maxX = Math.max(0, vw - reference.w);
    const maxY = Math.max(0, vh - effectiveHeight);

    reference.x = clamp(reference.x, 0, maxX);
    reference.y = clamp(reference.y, Math.min(TOP_INSET, maxY), maxY);
  }

  private renormalizeZ(): void {
    const ordered = [...this.items].sort((a, b) => a.z - b.z);
    this.nextZ = 1;
    for (const reference of ordered) {
      reference.z = this.nextZ++;
    }
  }
}

export const references = new ReferenceState();
