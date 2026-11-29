/**
 * Pure sRGB color math. HSV is the source of truth for the UI, RGB (0..255
 * integers) is what the engine consumes, and hex is only a display/parse format.
 */

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface HSV {
  h: number;
  s: number;
  v: number;
}

const HEX_PATTERN = /^[0-9a-fA-F]+$/;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value);
  return rounded < 0 ? 0 : rounded > 255 ? 255 : rounded;
}

function wrapHue(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const wrapped = value % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

/** Converts HSV (h 0..360, s/v 0..1) into an RGB object without allocating. */
export function hsvToRgbInto(
  h: number,
  s: number,
  v: number,
  out: RGB,
): RGB {
  const hue = wrapHue(h);
  const saturation = clamp01(s);
  const value = clamp01(v);

  const chroma = value * saturation;
  const sector = hue / 60;
  const second = chroma * (1 - Math.abs((sector % 2) - 1));
  const match = value - chroma;

  let red = 0;
  let green = 0;
  let blue = 0;

  switch (Math.floor(sector)) {
    case 0:
      red = chroma;
      green = second;
      break;
    case 1:
      red = second;
      green = chroma;
      break;
    case 2:
      green = chroma;
      blue = second;
      break;
    case 3:
      green = second;
      blue = chroma;
      break;
    case 4:
      red = second;
      blue = chroma;
      break;
    default:
      red = chroma;
      blue = second;
      break;
  }

  out.r = clampByte((red + match) * 255);
  out.g = clampByte((green + match) * 255);
  out.b = clampByte((blue + match) * 255);
  return out;
}

/** Allocating variant of `hsvToRgbInto` for one-off conversions. */
export function hsvToRgb(h: number, s: number, v: number): RGB {
  return hsvToRgbInto(h, s, v, { r: 0, g: 0, b: 0 });
}

/** Converts RGB (0..255 integers) into HSV without allocating. */
export function rgbToHsvInto(r: number, g: number, b: number, out: HSV): HSV {
  const red = clampByte(r) / 255;
  const green = clampByte(g) / 255;
  const blue = clampByte(b) / 255;

  const maximum = Math.max(red, green, blue);
  const minimum = Math.min(red, green, blue);
  const delta = maximum - minimum;

  out.v = maximum;
  out.s = maximum === 0 ? 0 : delta / maximum;

  if (delta === 0) {
    out.h = 0;
    return out;
  }

  let hue: number;
  if (maximum === red) {
    hue = ((green - blue) / delta) % 6;
  } else if (maximum === green) {
    hue = (blue - red) / delta + 2;
  } else {
    hue = (red - green) / delta + 4;
  }

  hue *= 60;
  out.h = hue < 0 ? hue + 360 : hue;
  return out;
}

/** Allocating variant of `rgbToHsvInto` for one-off conversions. */
export function rgbToHsv(r: number, g: number, b: number): HSV {
  return rgbToHsvInto(r, g, b, { h: 0, s: 0, v: 0 });
}

/**
 * Parses `#RGB`, `#RRGGBB`, `RGB`, or `RRGGBB` (case-insensitive, trimmed).
 * Returns `null` for anything else.
 */
export function parseHex(input: string): RGB | null {
  if (typeof input !== "string") return null;

  let body = input.trim();
  if (body.startsWith("#")) body = body.slice(1);

  if (!HEX_PATTERN.test(body)) return null;

  if (body.length === 3) {
    body =
      body[0] + body[0] + body[1] + body[1] + body[2] + body[2];
  } else if (body.length !== 6) {
    return null;
  }

  return {
    r: parseInt(body.slice(0, 2), 16),
    g: parseInt(body.slice(2, 4), 16),
    b: parseInt(body.slice(4, 6), 16),
  };
}

function toHexByte(channel: number): string {
  return clampByte(channel).toString(16).padStart(2, "0");
}

/** Formats RGB (0..255) as a lowercase `#rrggbb` string. */
export function toHex(r: number, g: number, b: number): string {
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}
