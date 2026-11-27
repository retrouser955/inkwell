import type { GrainVariant } from "./types";

export const GRAIN_TEXTURE_SIZE = 512;

interface GrainConfig {
  seed: number;
  /** Lattice cells across the tile at the first octave. */
  baseCells: number;
  octaves: number;
  contrast: number;
}

const GRAIN_CONFIGS: Record<GrainVariant, GrainConfig> = {
  fine: {
    seed: 0x1a2b3c4d,
    baseCells: 160,
    octaves: 3,
    contrast: 1.45,
  },
  paper: {
    seed: 0x5e6f7a8b,
    baseCells: 48,
    octaves: 3,
    contrast: 1.25,
  },
  rough: {
    seed: 0x9c0d1e2f,
    baseCells: 16,
    octaves: 2,
    contrast: 1.1,
  },
};

const grainCache = new Map<GrainVariant, OffscreenCanvas>();

/**
 * Tileable grayscale noise mask. RGB carries the noise value and alpha stores
 * the inverse (the paper "holes" that should remove paint), so the tile can be
 * used directly as a `destination-out` pattern.
 */
export function getGrainTexture(variant: GrainVariant): OffscreenCanvas {
  const cached = grainCache.get(variant);
  if (cached) return cached;

  const canvas = new OffscreenCanvas(
    GRAIN_TEXTURE_SIZE,
    GRAIN_TEXTURE_SIZE,
  );
  const context = canvas.getContext("2d");
  if (!context) {
    grainCache.set(variant, canvas);
    return canvas;
  }

  const config = GRAIN_CONFIGS[variant];
  const image = context.createImageData(
    GRAIN_TEXTURE_SIZE,
    GRAIN_TEXTURE_SIZE,
  );
  const data = image.data;

  let index = 0;
  for (let y = 0; y < GRAIN_TEXTURE_SIZE; y++) {
    for (let x = 0; x < GRAIN_TEXTURE_SIZE; x++) {
      const raw = tileableFbm(
        x,
        y,
        config.seed,
        config.baseCells,
        config.octaves,
      );
      const noise = clamp01(
        (raw - 0.5) * config.contrast + 0.5,
      );
      const gray = Math.round(noise * 255);

      data[index] = gray;
      data[index + 1] = gray;
      data[index + 2] = gray;
      data[index + 3] = Math.round((1 - noise) * 255);
      index += 4;
    }
  }

  context.putImageData(image, 0, 0);
  grainCache.set(variant, canvas);
  return canvas;
}

function tileableFbm(
  x: number,
  y: number,
  seed: number,
  baseCells: number,
  octaves: number,
): number {
  let value = 0;
  let amplitude = 1;
  let total = 0;
  let cells = baseCells;

  for (let octave = 0; octave < octaves; octave++) {
    value +=
      amplitude *
      tileableValueNoise(
        x,
        y,
        cells,
        (seed + octave * 1013) >>> 0,
      );
    total += amplitude;
    amplitude *= 0.5;
    cells *= 2;
  }

  return value / total;
}

function tileableValueNoise(
  x: number,
  y: number,
  cells: number,
  seed: number,
): number {
  const gridX = (x / GRAIN_TEXTURE_SIZE) * cells;
  const gridY = (y / GRAIN_TEXTURE_SIZE) * cells;
  const cellX = Math.floor(gridX);
  const cellY = Math.floor(gridY);
  const fractionX = gridX - cellX;
  const fractionY = gridY - cellY;
  const smoothX = fractionX * fractionX * (3 - 2 * fractionX);
  const smoothY = fractionY * fractionY * (3 - 2 * fractionY);

  const wrappedX = cellX % cells;
  const wrappedY = cellY % cells;
  const nextX = (wrappedX + 1) % cells;
  const nextY = (wrappedY + 1) % cells;

  const topLeft = hashCell(wrappedX, wrappedY, seed);
  const topRight = hashCell(nextX, wrappedY, seed);
  const bottomLeft = hashCell(wrappedX, nextY, seed);
  const bottomRight = hashCell(nextX, nextY, seed);

  const top = topLeft + (topRight - topLeft) * smoothX;
  const bottom = bottomLeft + (bottomRight - bottomLeft) * smoothX;
  return top + (bottom - top) * smoothY;
}

function hashCell(x: number, y: number, seed: number): number {
  let hash =
    seed ^
    Math.imul(x, 0x27d4eb2d) ^
    Math.imul(y, 0x165667b1);
  hash = Math.imul(hash ^ (hash >>> 15), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}
