import { BrushEngine } from "../brush";
import { Document } from "../document";
import { History } from "../history";
import type { BrushPreset } from "./types";

const PREVIEW_WIDTH = 200;
const PREVIEW_HEIGHT = 48;
const PREVIEW_SCALE = 2;
const PREVIEW_STEPS = 28;
const PAPER_COLOR = "#f4f1ea";
const INK_COLOR = "#1f1f1f";
const ERASER_BAND_COLOR = "#4a4a4a";

const previewCache = new Map<string, OffscreenCanvas>();

/**
 * Renders a small wavy sample stroke with the preset's real engine settings.
 * The result is cached per preset so opening the picker again is instant.
 */
export function getBrushPreview(preset: BrushPreset): OffscreenCanvas {
  const cached = previewCache.get(preset.id);
  if (cached) return cached;

  const width = PREVIEW_WIDTH * PREVIEW_SCALE;
  const height = PREVIEW_HEIGHT * PREVIEW_SCALE;
  const output = new OffscreenCanvas(width, height);
  const outputContext = output.getContext("2d");

  const inkDocument = new Document(width, height);
  const history = new History(inkDocument, () => {});
  const engine = new BrushEngine(
    inkDocument,
    preset,
    history,
    () => {},
    () => {},
  );

  const isEraser =
    preset.category === "eraser" || preset.blend === "erase";
  const isDirect =
    preset.blend === "smudge" || preset.blend === "blur";
  engine.mode = isEraser ? "eraser" : "brush";
  engine.size = previewSize(preset) * PREVIEW_SCALE;
  engine.opacity = preset.opacity.default;
  engine.color = { r: 31, g: 31, b: 31 };

  const layerContext = inkDocument.activeLayer.canvas.getContext("2d");
  if (isDirect && layerContext) {
    const stripeWidth = 16 * PREVIEW_SCALE;
    layerContext.fillStyle = PAPER_COLOR;
    layerContext.fillRect(0, 0, width, height);
    layerContext.fillStyle = INK_COLOR;
    for (let x = -stripeWidth; x < width; x += stripeWidth * 2) {
      layerContext.fillRect(x, 0, stripeWidth, height);
    }
  } else if (isEraser && layerContext) {
    layerContext.fillStyle = ERASER_BAND_COLOR;
    layerContext.fillRect(
      0,
      height * 0.22,
      width,
      height * 0.56,
    );
  }

  const margin = 14 * PREVIEW_SCALE;
  const amplitude = 9 * PREVIEW_SCALE;
  const centerY = height * 0.5;
  const usableWidth = width - margin * 2;

  engine.begin(margin, centerY, 0.7, 40, 0);
  for (let step = 1; step <= PREVIEW_STEPS; step++) {
    const t = step / PREVIEW_STEPS;
    engine.extend(
      margin + usableWidth * t,
      centerY + Math.sin(t * Math.PI * 2) * amplitude,
      0.2 + 0.8 * Math.sin(Math.PI * t),
      40,
      0,
    );
  }
  engine.end();

  if (outputContext) {
    outputContext.fillStyle = PAPER_COLOR;
    outputContext.fillRect(0, 0, width, height);
    outputContext.drawImage(inkDocument.activeLayer.canvas, 0, 0);
  }

  previewCache.set(preset.id, output);
  return output;
}

function previewSize(preset: BrushPreset): number {
  return Math.max(2, Math.min(26, preset.size.default * 0.45));
}
