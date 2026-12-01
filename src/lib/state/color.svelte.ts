import {
  hsvToRgb,
  parseHex,
  rgbToHsvInto,
  toHex,
} from "$lib/engine/color";
import type { HSV, RGB } from "$lib/engine/color";

const INITIAL_V = 26 / 255;
const SWATCHES_KEY = "inkwell.colorSwatches";

export const MAX_RECENT_COLORS = 20;
export const MAX_SAVED_SWATCHES = 30;

/** Shared scratch for RGB -> HSV conversions; setRGB copies the values out. */
const hsvScratch: HSV = { h: 0, s: 0, v: 0 };

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function wrapHue(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const wrapped = value % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

/**
 * HSV color state. HSV is the source of truth, so picking a gray/black does
 * not throw away the user's hue; RGB and hex are derived for the engine and UI.
 */
export class ColorState {
  h = $state(0);
  s = $state(0);
  v = $state(INITIAL_V);

  readonly rgb: RGB = $derived(hsvToRgb(this.h, this.s, this.v));
  readonly hex: string = $derived(toHex(this.rgb.r, this.rgb.g, this.rgb.b));

  setHSV(h: number, s: number, v: number): void {
    this.h = wrapHue(h);
    this.s = clamp01(s);
    this.v = clamp01(v);
  }

  setHue(h: number): void {
    this.h = wrapHue(h);
  }

  setSV(s: number, v: number): void {
    this.s = clamp01(s);
    this.v = clamp01(v);
  }

  setRGB(r: number, g: number, b: number): void {
    rgbToHsvInto(r, g, b, hsvScratch);

    // Achromatic and black colors carry no hue information, so keep the
    // previous hue. Black also carries no saturation, so keep that too.
    const hue =
      hsvScratch.s === 0 || hsvScratch.v === 0 ? this.h : hsvScratch.h;
    const saturation =
      hsvScratch.v === 0 ? this.s : hsvScratch.s;

    this.h = hue;
    this.s = saturation;
    this.v = hsvScratch.v;
  }

  /** Returns false (and leaves the color untouched) for invalid hex input. */
  setHex(input: string): boolean {
    const rgb = parseHex(input);
    if (!rgb) return false;
    this.setRGB(rgb.r, rgb.g, rgb.b);
    return true;
  }
}

export const color = new ColorState();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeHex(input: string): string | null {
  const rgb = parseHex(input);
  return rgb ? toHex(rgb.r, rgb.g, rgb.b) : null;
}

function sanitizeList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];

  const colors: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const hex = normalizeHex(item);
    if (!hex || colors.includes(hex)) continue;
    colors.push(hex);
    if (colors.length >= limit) break;
  }
  return colors;
}

/**
 * Recent colors (pushed on stroke commit) and user-saved swatches. Both lists
 * are persisted together under one localStorage key and validated on load.
 */
export class ColorSwatchState {
  recents = $state<string[]>([]);
  saved = $state<string[]>([]);

  constructor() {
    this.restore();
  }

  /** Dedupes and moves the color to the front, capped at 20 entries. */
  push(hex: string): void {
    const normalized = normalizeHex(hex);
    if (!normalized) return;
    if (this.recents[0] === normalized) return;

    this.recents = [
      normalized,
      ...this.recents.filter((current) => current !== normalized),
    ].slice(0, MAX_RECENT_COLORS);
    this.persist();
  }

  /** Adds the current color once; no reordering once saved. */
  saveCurrent(hex: string): void {
    const normalized = normalizeHex(hex);
    if (!normalized) return;
    if (this.saved.includes(normalized)) return;
    if (this.saved.length >= MAX_SAVED_SWATCHES) return;

    this.saved = [...this.saved, normalized];
    this.persist();
  }

  removeSaved(hex: string): void {
    const next = this.saved.filter((current) => current !== hex);
    if (next.length === this.saved.length) return;

    this.saved = next;
    this.persist();
  }

  private restore(): void {
    if (typeof localStorage === "undefined") return;

    try {
      const text = localStorage.getItem(SWATCHES_KEY);
      if (!text) return;

      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) {
        this.recents = [];
        this.saved = [];
        return;
      }

      this.recents = sanitizeList(parsed.recents, MAX_RECENT_COLORS);
      this.saved = sanitizeList(parsed.saved, MAX_SAVED_SWATCHES);
    } catch {
      // Corrupt storage must not break the picker: fall back to empty lists.
      this.recents = [];
      this.saved = [];
    }
  }

  private persist(): void {
    if (typeof localStorage === "undefined") return;

    try {
      localStorage.setItem(
        SWATCHES_KEY,
        JSON.stringify({ recents: this.recents, saved: this.saved }),
      );
    } catch {
      // Storage may be full or blocked; the session still works.
    }
  }
}

export const recentColors = new ColorSwatchState();
