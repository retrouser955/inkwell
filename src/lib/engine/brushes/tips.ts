import { mulberry32 } from "./random";
import type { TipKind } from "./types";

export interface TipMask {
  readonly key: string;
  /** White alpha mask on a transparent square canvas. */
  readonly canvas: OffscreenCanvas;
  /** Bitmap edge length in pixels (the bucketed brush size). */
  readonly size: number;
}

const MIN_TIP_SIZE = 8;
const MAX_TIP_SIZE = 512;
const TIP_CACHE_LIMIT = 32;
const TINT_CACHE_LIMIT = 32;

const SIZE_BUCKETS = [
  8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512,
];

const KIND_SEEDS: Record<TipKind, number> = {
  round: 0,
  flat: 1,
  bristle: 2,
  chalk: 3,
  splatter: 4,
};

const tipCache = new Map<string, TipMask>();
const tintCache = new Map<string, OffscreenCanvas>();

export function getTipMask(
  kind: TipKind,
  brushSize: number,
  hardness: number,
  roundness: number,
  seed: number,
): TipMask {
  const size = tipSizeBucket(brushSize);
  const normalizedHardness = clamp01(hardness);
  const normalizedRoundness = clamp01(roundness);
  const normalizedSeed = seed >>> 0;
  const key =
    `${kind}:${size}:${normalizedHardness.toFixed(3)}:` +
    `${normalizedRoundness.toFixed(3)}:${normalizedSeed}`;

  const cached = lruGet(tipCache, key);
  if (cached) return cached;

  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext("2d");
  const mask: TipMask = { key, canvas, size };
  if (!context) return mask;

  switch (kind) {
    case "round":
      drawRoundTip(context, size, normalizedHardness);
      break;
    case "flat":
      drawFlatTip(context, size, normalizedHardness);
      break;
    case "bristle":
      drawBristleTip(
        context,
        size,
        normalizedHardness,
        mulberry32(randomSeed(normalizedSeed, kind)),
      );
      break;
    case "chalk":
      drawChalkTip(context, size, normalizedHardness, normalizedSeed);
      break;
    case "splatter":
      drawSplatterTip(
        context,
        size,
        normalizedHardness,
        mulberry32(randomSeed(normalizedSeed, kind)),
      );
      break;
  }

  lruSet(tipCache, key, mask, TIP_CACHE_LIMIT);
  return mask;
}

export function getTintedTip(tip: TipMask, color: string): OffscreenCanvas {
  const key = `${tip.key}|${color}`;
  const cached = lruGet(tintCache, key);
  if (cached) return cached;

  const canvas = new OffscreenCanvas(tip.size, tip.size);
  const context = canvas.getContext("2d");
  if (!context) return tip.canvas;

  context.drawImage(tip.canvas, 0, 0);
  context.globalCompositeOperation = "source-in";
  context.fillStyle = color;
  context.fillRect(0, 0, tip.size, tip.size);
  context.globalCompositeOperation = "source-over";

  lruSet(tintCache, key, canvas, TINT_CACHE_LIMIT);
  return canvas;
}

function drawRoundTip(
  context: OffscreenCanvasRenderingContext2D,
  size: number,
  hardness: number,
): void {
  const center = size * 0.5;
  const radius = size * 0.5;

  if (hardness >= 0.995) {
    context.fillStyle = "#ffffff";
    context.beginPath();
    context.arc(center, center, Math.max(0.5, radius - 0.5), 0, Math.PI * 2);
    context.fill();
    return;
  }

  const gradient = context.createRadialGradient(
    center,
    center,
    0,
    center,
    center,
    radius,
  );
  gradient.addColorStop(0, "rgba(255, 255, 255, 1)");
  gradient.addColorStop(
    clamp(hardness, 0.001, 0.999),
    "rgba(255, 255, 255, 1)",
  );
  gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
}

function drawFlatTip(
  context: OffscreenCanvasRenderingContext2D,
  size: number,
  hardness: number,
): void {
  // The mask keeps a circular footprint. Roundness is applied as a width
  // scale while stamping, which keeps the ellipse crisp at any rotation.
  drawRoundTip(context, size, Math.max(hardness, 0.55));
}

function drawBristleTip(
  context: OffscreenCanvasRenderingContext2D,
  size: number,
  hardness: number,
  random: () => number,
): void {
  const center = size * 0.5;
  const radius = size * 0.5 * 0.92;
  const count = Math.round(30 + (size / MAX_TIP_SIZE) * 50);
  const alphaScale = 0.3 + clamp01(hardness) * 0.55;

  context.lineCap = "round";

  for (let i = 0; i < count; i++) {
    const angle = random() * Math.PI * 2;
    const distance = Math.sqrt(random()) * radius;
    const startX = center + Math.cos(angle) * distance;
    const startY = center + Math.sin(angle) * distance;

    const length = size * (0.02 + random() * 0.08);
    const direction = (random() - 0.5) * 0.35;
    const endX = startX + Math.cos(direction) * length;
    const endY = startY + Math.sin(direction) * length;

    const alpha = alphaScale * (0.35 + random() * 0.65);
    const lineWidth = Math.max(0.75, size * (0.008 + random() * 0.018));

    context.strokeStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
    context.lineWidth = lineWidth;
    context.beginPath();
    context.moveTo(startX, startY);
    context.lineTo(endX, endY);
    context.stroke();
  }
}

function drawChalkTip(
  context: OffscreenCanvasRenderingContext2D,
  size: number,
  hardness: number,
  seed: number,
): void {
  const image = context.createImageData(size, size);
  const data = image.data;
  const center = size * 0.5;
  const radius = size * 0.5;
  const solid = clamp(hardness, 0, 0.98);
  const softness = Math.max(1e-4, 1 - solid);
  const noiseCell = Math.max(1.5, size / 28);

  let index = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const deltaX = (x + 0.5 - center) / radius;
      const deltaY = (y + 0.5 - center) / radius;
      const distance = Math.sqrt(
        deltaX * deltaX + deltaY * deltaY,
      );

      let alpha = 0;
      if (distance <= solid) {
        alpha = 1;
      } else if (distance < 1) {
        alpha = 1 - (distance - solid) / softness;
      }

      if (alpha > 0) {
        const noise = fbm(x / noiseCell, y / noiseCell, seed);
        const speckle = noise < 0.3 ? 0.2 : 1;
        alpha *= (0.35 + 0.65 * noise) * speckle;
      }

      data[index] = 255;
      data[index + 1] = 255;
      data[index + 2] = 255;
      data[index + 3] = Math.round(clamp01(alpha) * 255);
      index += 4;
    }
  }

  context.putImageData(image, 0, 0);
}

function drawSplatterTip(
  context: OffscreenCanvasRenderingContext2D,
  size: number,
  hardness: number,
  random: () => number,
): void {
  const center = size * 0.5;
  const radius = size * 0.5;
  const count = Math.round(10 + (size / MAX_TIP_SIZE) * 22);
  const edgeSoftness = Math.max(0.5, (1 - clamp01(hardness)) * radius);

  for (let i = 0; i < count; i++) {
    const angle = random() * Math.PI * 2;
    const distance = Math.sqrt(random()) * radius * 0.82;
    const dotRadius = Math.max(
      0.75,
      size * (0.012 + Math.pow(random(), 2) * 0.09),
    );
    const clampedDistance = Math.min(
      distance,
      Math.max(0, radius - dotRadius),
    );
    const x = center + Math.cos(angle) * clampedDistance;
    const y = center + Math.sin(angle) * clampedDistance;
    const alpha = 0.5 + random() * 0.5;

    if (edgeSoftness <= 1) {
      context.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
    } else {
      const gradient = context.createRadialGradient(
        x,
        y,
        Math.max(0, dotRadius - edgeSoftness),
        x,
        y,
        dotRadius,
      );
      gradient.addColorStop(
        0,
        `rgba(255, 255, 255, ${alpha.toFixed(3)})`,
      );
      gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
      context.fillStyle = gradient;
    }

    context.beginPath();
    context.arc(x, y, dotRadius, 0, Math.PI * 2);
    context.fill();
  }
}

function randomSeed(seed: number, kind: TipKind): number {
  return (seed + KIND_SEEDS[kind] * 7919) >>> 0;
}

function tipSizeBucket(brushSize: number): number {
  const clamped = clamp(
    Math.ceil(brushSize),
    MIN_TIP_SIZE,
    MAX_TIP_SIZE,
  );

  for (const bucket of SIZE_BUCKETS) {
    if (clamped <= bucket) return bucket;
  }
  return MAX_TIP_SIZE;
}

function valueNoise(x: number, y: number, seed: number): number {
  const cellX = Math.floor(x);
  const cellY = Math.floor(y);
  const fractionX = x - cellX;
  const fractionY = y - cellY;
  const smoothX = fractionX * fractionX * (3 - 2 * fractionX);
  const smoothY = fractionY * fractionY * (3 - 2 * fractionY);

  const topLeft = hash2D(cellX, cellY, seed);
  const topRight = hash2D(cellX + 1, cellY, seed);
  const bottomLeft = hash2D(cellX, cellY + 1, seed);
  const bottomRight = hash2D(cellX + 1, cellY + 1, seed);

  const top = topLeft + (topRight - topLeft) * smoothX;
  const bottom = bottomLeft + (bottomRight - bottomLeft) * smoothX;
  return top + (bottom - top) * smoothY;
}

function fbm(x: number, y: number, seed: number): number {
  let value = 0;
  let amplitude = 0.5;
  let total = 0;
  let frequency = 1;

  for (let octave = 0; octave < 4; octave++) {
    value +=
      amplitude *
      valueNoise(
        x * frequency,
        y * frequency,
        (seed + octave * 1013) >>> 0,
      );
    total += amplitude;
    amplitude *= 0.5;
    frequency *= 2;
  }

  return value / total;
}

function hash2D(x: number, y: number, seed: number): number {
  let hash =
    seed ^
    Math.imul(x, 0x27d4eb2d) ^
    Math.imul(y, 0x165667b1);
  hash = Math.imul(hash ^ (hash >>> 15), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

function lruGet<T>(cache: Map<string, T>, key: string): T | undefined {
  const value = cache.get(key);
  if (value === undefined) return undefined;

  cache.delete(key);
  cache.set(key, value);
  return value;
}

function lruSet<T>(
  cache: Map<string, T>,
  key: string,
  value: T,
  limit: number,
): void {
  cache.delete(key);
  cache.set(key, value);

  while (cache.size > limit) {
    const oldest = cache.keys().next();
    if (oldest.done) return;
    cache.delete(oldest.value);
  }
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}
