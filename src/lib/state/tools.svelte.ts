import type { BrushMode } from "$lib/engine/brush";
import type { SelectMode } from "$lib/engine/selection/selection";
import type {
  SelectShape,
  WandSample,
} from "$lib/engine/selection/selectTool";
import {
  BRUSH_PRESETS,
  DEFAULT_BRUSH_ID,
  getBrushPreset,
} from "$lib/engine/brushes/presets";
import type { BrushCategory } from "$lib/engine/brushes/types";
import type {
  StabilizerMode,
  StabilizerSettings,
} from "$lib/engine/stabilizer";

const STORAGE_KEY = "inkwell.stabilization";

interface StoredStabilization {
  override: StabilizerSettings | null;
  showRope: boolean;
}

function firstPresetId(category: BrushCategory): string {
  for (const preset of BRUSH_PRESETS) {
    if (preset.category === category) return preset.id;
  }
  return DEFAULT_BRUSH_ID;
}

function isMode(value: unknown): value is StabilizerMode {
  return (
    value === "off" ||
    value === "smooth" ||
    value === "average" ||
    value === "rope"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function parseSettings(value: unknown): StabilizerSettings | null {
  if (!isRecord(value)) return null;
  if (!isMode(value.mode)) return null;
  if (typeof value.amount !== "number" || !Number.isFinite(value.amount)) {
    return null;
  }
  if (typeof value.catchUp !== "boolean") return null;

  return {
    mode: value.mode,
    amount: clamp01(value.amount),
    catchUp: value.catchUp,
  };
}

const defaultBrush = getBrushPreset(DEFAULT_BRUSH_ID);

export class ToolState {
  tool = $state<BrushMode | "select" | "transform">("brush");
  color = $state("#1a1a1a");
  activeBrushId = $state(DEFAULT_BRUSH_ID);
  size = $state(defaultBrush.size.default);
  opacity = $state(defaultBrush.opacity.default);
  selectShape = $state<SelectShape>("rect");
  selectMode = $state<SelectMode>("replace");
  wandTolerance = $state(32);
  wandContiguous = $state(true);
  wandSample = $state<WandSample>("layer");
  transformUniform = $state(true);
  transformSnap = $state(false);
  /** Non-null once the user edits the active brush's stabilization. */
  stabilizationOverride = $state<StabilizerSettings | null>(null);
  showRope = $state(true);
  lastBrushByCategory = $state<Record<BrushCategory, string>>({
    pen: firstPresetId("pen"),
    pencil: firstPresetId("pencil"),
    paint: firstPresetId("paint"),
    tools: firstPresetId("tools"),
    eraser: firstPresetId("eraser"),
  });

  private lastNonEraserId = DEFAULT_BRUSH_ID;

  constructor() {
    this.restore();
  }

  /** Override when set, otherwise the active brush preset's own settings. */
  get stabilization(): StabilizerSettings {
    return (
      this.stabilizationOverride ??
      getBrushPreset(this.activeBrushId).stabilization
    );
  }

  selectBrush(id: string): void {
    const preset = getBrushPreset(id);

    this.activeBrushId = preset.id;
    this.lastBrushByCategory[preset.category] = preset.id;
    this.size = preset.size.default;
    this.opacity = preset.opacity.default;
    this.stabilizationOverride = null;

    if (preset.category === "eraser") {
      this.tool = "eraser";
    } else {
      this.lastNonEraserId = preset.id;
      this.tool = "brush";
    }

    this.persist();
  }

  selectTool(tool: BrushMode | "select" | "transform"): void {
    if (this.tool === tool) return;

    if (tool === "select" || tool === "transform") {
      this.tool = tool;
      return;
    }

    this.tool = tool;
    const presetId =
      tool === "eraser"
        ? this.lastBrushByCategory.eraser
        : this.lastNonEraserId;
    const preset = getBrushPreset(presetId);

    this.activeBrushId = preset.id;
    this.size = preset.size.default;
    this.opacity = preset.opacity.default;
    this.stabilizationOverride = null;
    this.persist();
  }

  /** Changes only the active tool, preserving brush size/opacity. */
  setTool(tool: BrushMode | "select" | "transform"): void {
    this.tool = tool;
  }

  setStabilization(patch: Partial<StabilizerSettings>): void {
    const current = this.stabilization;
    this.stabilizationOverride = {
      mode: patch.mode ?? current.mode,
      amount:
        patch.amount !== undefined && Number.isFinite(patch.amount)
          ? clamp01(patch.amount)
          : current.amount,
      catchUp: patch.catchUp ?? current.catchUp,
    };
    this.persist();
  }

  adjustStabilizationAmount(delta: number): void {
    if (!Number.isFinite(delta)) return;
    this.setStabilization({ amount: this.stabilization.amount + delta });
  }

  resetStabilization(): void {
    this.stabilizationOverride = null;
    this.persist();
  }

  setShowRope(showRope: boolean): void {
    this.showRope = showRope;
    this.persist();
  }

  private restore(): void {
    if (typeof localStorage === "undefined") return;

    try {
      const text = localStorage.getItem(STORAGE_KEY);
      if (!text) return;

      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) return;

      if (typeof parsed.showRope === "boolean") {
        this.showRope = parsed.showRope;
      }
      const override = parseSettings(parsed.override);
      if (override) this.stabilizationOverride = override;
    } catch {
      // Ignore missing, blocked, or malformed storage.
    }
  }

  private persist(): void {
    if (typeof localStorage === "undefined") return;

    try {
      const override = this.stabilizationOverride;
      const value: StoredStabilization = {
        override: override
          ? {
              mode: override.mode,
              amount: override.amount,
              catchUp: override.catchUp,
            }
          : null,
        showRope: this.showRope,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    } catch {
      // Storage may be full or blocked; the session still works.
    }
  }
}

export const tools = new ToolState();
