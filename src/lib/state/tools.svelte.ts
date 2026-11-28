import type { BrushMode } from "$lib/engine/brush";
import {
  BRUSH_PRESETS,
  DEFAULT_BRUSH_ID,
  getBrushPreset,
} from "$lib/engine/brushes/presets";
import type { BrushCategory } from "$lib/engine/brushes/types";
import type { StabilizerMode } from "$lib/engine/stabilizer";

function firstPresetId(category: BrushCategory): string {
  for (const preset of BRUSH_PRESETS) {
    if (preset.category === category) return preset.id;
  }
  return DEFAULT_BRUSH_ID;
}

const defaultBrush = getBrushPreset(DEFAULT_BRUSH_ID);

export class ToolState {
  tool = $state<BrushMode>("brush");
  color = $state("#1a1a1a");
  activeBrushId = $state(DEFAULT_BRUSH_ID);
  size = $state(defaultBrush.size.default);
  opacity = $state(defaultBrush.opacity.default);
  stabilizationMode = $state<StabilizerMode>(
    defaultBrush.stabilization.mode,
  );
  stabilizationAmount = $state(defaultBrush.stabilization.amount);
  lastBrushByCategory = $state<Record<BrushCategory, string>>({
    pen: firstPresetId("pen"),
    pencil: firstPresetId("pencil"),
    paint: firstPresetId("paint"),
    tools: firstPresetId("tools"),
    eraser: firstPresetId("eraser"),
  });

  private lastNonEraserId = DEFAULT_BRUSH_ID;

  selectBrush(id: string): void {
    const preset = getBrushPreset(id);

    this.activeBrushId = preset.id;
    this.lastBrushByCategory[preset.category] = preset.id;
    this.size = preset.size.default;
    this.opacity = preset.opacity.default;
    this.stabilizationMode = preset.stabilization.mode;
    this.stabilizationAmount = preset.stabilization.amount;

    if (preset.category === "eraser") {
      this.tool = "eraser";
    } else {
      this.lastNonEraserId = preset.id;
      this.tool = "brush";
    }
  }

  selectTool(tool: BrushMode): void {
    if (this.tool === tool) return;

    this.tool = tool;
    const presetId =
      tool === "eraser"
        ? this.lastBrushByCategory.eraser
        : this.lastNonEraserId;
    const preset = getBrushPreset(presetId);

    this.activeBrushId = preset.id;
    this.size = preset.size.default;
    this.opacity = preset.opacity.default;
    this.stabilizationMode = preset.stabilization.mode;
    this.stabilizationAmount = preset.stabilization.amount;
  }
}

export const tools = new ToolState();
