import {
  hsvToRgb,
  parseHex,
  rgbToHsvInto,
  toHex,
} from "$lib/engine/color";
import type { HSV, RGB } from "$lib/engine/color";

const INITIAL_V = 26 / 255;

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
