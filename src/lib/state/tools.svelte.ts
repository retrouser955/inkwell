import {
  DEFAULT_BRUSH_SETTINGS,
  type BrushMode,
} from "$lib/engine/brush";

export class ToolState {
  tool = $state<BrushMode>("brush");
  color = $state("#1a1a1a");
  size = $state(DEFAULT_BRUSH_SETTINGS.size);
  opacity = $state(DEFAULT_BRUSH_SETTINGS.opacity);
}

export const tools = new ToolState();
