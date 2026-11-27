import type { BrushPreset } from "./types";

export const BRUSH_PRESETS: BrushPreset[] = [
  {
    id: "round-pen",
    name: "Round Pen",
    category: "pen",
    tip: {
      kind: "round",
      hardness: 0.8,
      roundness: 1,
      angle: 0,
    },
    spacing: 0.1,
    size: { min: 1, max: 256, default: 64 },
    opacity: { default: 1 },
    flow: 1,
    dynamics: {
      pressureToSize: { curve: "linear", min: 0.2 },
      pressureToOpacity: { curve: "linear", min: 0.5 },
      tiltToSize: 0,
      sizeJitter: 0,
      opacityJitter: 0,
      angleJitter: 0,
      scatter: 0,
      rotateMode: "fixed",
    },
    grain: null,
    smoothing: 0.4,
    blend: "normal",
  },
];

export const DEFAULT_BRUSH_ID = BRUSH_PRESETS[0].id;

export function getBrushPreset(id: string): BrushPreset {
  for (const preset of BRUSH_PRESETS) {
    if (preset.id === id) return preset;
  }
  return BRUSH_PRESETS[0];
}
