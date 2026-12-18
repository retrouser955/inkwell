export type BlendMode =
  | "normal"
  | "multiply"
  | "screen"
  | "overlay"
  | "darken"
  | "lighten"
  | "color-dodge"
  | "color-burn"
  | "soft-light"
  | "hard-light"
  | "difference";

export const BLEND_MODES: readonly BlendMode[] = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "soft-light",
  "hard-light",
  "difference",
];

export interface Layer {
  /** Stable identity. Never use the array index. */
  readonly id: string;
  name: string;
  readonly canvas: OffscreenCanvas;
  visible: boolean;
  locked: boolean;
  alphaLock: boolean;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  clipped: boolean;
  /** Incremented on every pixel change so cached thumbnails rebuild. */
  dirtyVersion: number;
}

export interface LayerOptions {
  name: string;
  fill?: string | null;
  visible?: boolean;
  locked?: boolean;
  alphaLock?: boolean;
  opacity?: number;
  blend?: BlendMode;
  clipped?: boolean;
}

export function createLayer(
  id: string,
  width: number,
  height: number,
  options: LayerOptions,
): Layer {
  const canvas = new OffscreenCanvas(width, height);
  // Always attach a 2D context, even for transparent layers that are never
  // painted before saving: OffscreenCanvas.convertToBlob() throws when no
  // rendering context has been created yet.
  const context = canvas.getContext("2d");
  const fill = options.fill ?? null;

  if (fill !== null && context) {
    context.fillStyle = fill;
    context.fillRect(0, 0, width, height);
  }

  return {
    id,
    name: options.name,
    canvas,
    visible: options.visible ?? true,
    locked: options.locked ?? false,
    alphaLock: options.alphaLock ?? false,
    opacity: clamp01(options.opacity ?? 1),
    blend: options.blend ?? "normal",
    clipped: options.clipped ?? false,
    dirtyVersion: 0,
  };
}

export function markLayerDirty(layer: Layer): void {
  layer.dirtyVersion++;
}

/** Canvas 2D has a composite operation for every blend mode but normal. */
export function blendToCompositeOperation(
  mode: BlendMode,
): GlobalCompositeOperation {
  return mode === "normal" ? "source-over" : mode;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}
