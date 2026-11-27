import type { BrushMode } from "$lib/engine/brush";
import {
  DEFAULT_BRUSH_ID,
  getBrushPreset,
} from "$lib/engine/brushes/presets";

const defaultBrush = getBrushPreset(DEFAULT_BRUSH_ID);

export class ToolState {
  tool = $state<BrushMode>("brush");
  color = $state("#1a1a1a");
  activeBrushId = $state(DEFAULT_BRUSH_ID);
  size = $state(defaultBrush.size.default);
  opacity = $state(defaultBrush.opacity.default);
}

export const tools = new ToolState();
