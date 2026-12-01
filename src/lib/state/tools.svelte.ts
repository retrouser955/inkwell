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
  EyedropperSize,
  EyedropperSource,
} from "$lib/engine/eyedropper";
import type {
  StabilizerMode,
  StabilizerSettings,
} from "$lib/engine/stabilizer";

export type Tool = BrushMode | "select" | "transform" | "eyedropper";

const STORAGE_KEY = "inkwell.stabilization";
const SIZES_KEY = "inkwell.brushSizes";
const ADJUST_AFTER_IMPORT_KEY = "inkwell.adjustAfterImport";
const EYEDROPPER_KEY = "inkwell.eyedropper";

const MIN_SIZE = 1;
const MAX_SIZE = 256;

interface StoredStabilization {
  /** Per-brush overrides keyed by brush id. */
  overrides: Record<string, StabilizerSettings>;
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

function clampSize(value: number): number {
  if (!Number.isFinite(value)) return MIN_SIZE;
  return value < MIN_SIZE ? MIN_SIZE : value > MAX_SIZE ? MAX_SIZE : value;
}

const defaultBrush = getBrushPreset(DEFAULT_BRUSH_ID);

export class ToolState {
  tool = $state<Tool>("brush");
  /** Tool restored after an eyedropper pick, cancel, or Alt release. */
  previousTool = $state<Tool>("brush");
  eyedropperSize = $state<EyedropperSize>(1);
  eyedropperSource = $state<EyedropperSource>("all");
  /** Press-and-hold a drawing stroke to pick its color. */
  holdToPick = $state(true);
  /** Use the pen barrel button to pick a color while held. */
  barrelButtonPicks = $state(false);
  activeBrushId = $state(DEFAULT_BRUSH_ID);
  /** Brush size in document pixels, remembered per brush and persisted. */
  private sizeValue = $state(defaultBrush.size.default);
  opacity = $state(defaultBrush.opacity.default);
  selectShape = $state<SelectShape>("rect");
  selectMode = $state<SelectMode>("replace");
  wandTolerance = $state(32);
  wandContiguous = $state(true);
  wandSample = $state<WandSample>("layer");
  transformUniform = $state(true);
  transformSnap = $state(false);
  /** Start a floating transform for single-file imports when enabled. */
  adjustAfterImport = $state(true);
  /** Non-null once the user edits the active brush's stabilization. */
  stabilizationOverride = $state<StabilizerSettings | null>(null);
  /** Persisted overrides for every brush the user has edited, by brush id. */
  private readonly stabilizationByBrush: Record<string, StabilizerSettings> =
    {};
  /** Persisted sizes for every brush the user has resized, by brush id. */
  private readonly sizeByBrush: Record<string, number> = {};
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

  get size(): number {
    return this.sizeValue;
  }

  /** Every size change is remembered for the active brush and persisted. */
  set size(value: number) {
    const next = clampSize(value);
    this.sizeValue = next;
    this.sizeByBrush[this.activeBrushId] = next;
    this.persistSizes();
  }

  selectBrush(id: string): void {
    const preset = getBrushPreset(id);

    this.activeBrushId = preset.id;
    this.lastBrushByCategory[preset.category] = preset.id;
    this.loadBrushSize();
    this.opacity = preset.opacity.default;
    this.loadBrushStabilization();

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
    this.loadBrushSize();
    this.opacity = preset.opacity.default;
    this.loadBrushStabilization();
    this.persist();
  }

  /** Changes only the active tool, preserving brush size/opacity. */
  setTool(tool: BrushMode | "select" | "transform"): void {
    this.tool = tool;
  }

  /** Activates the eyedropper and remembers the tool to return to. */
  selectEyedropper(): void {
    if (this.tool === "eyedropper") return;
    this.previousTool = this.tool;
    this.tool = "eyedropper";
  }

  /** Leaves the eyedropper after a pick, cancel, or Alt release. */
  restorePreviousTool(): void {
    if (this.tool !== "eyedropper") return;

    const previous = this.previousTool;
    this.tool =
      previous === "transform" || previous === "eyedropper"
        ? "brush"
        : previous;
  }

  setHoldToPick(value: boolean): void {
    this.holdToPick = value;
    this.persistEyedropperOptions();
  }

  setBarrelButtonPicks(value: boolean): void {
    this.barrelButtonPicks = value;
    this.persistEyedropperOptions();
  }

  setStabilization(patch: Partial<StabilizerSettings>): void {
    const current = this.stabilization;
    const next: StabilizerSettings = {
      mode: patch.mode ?? current.mode,
      amount:
        patch.amount !== undefined && Number.isFinite(patch.amount)
          ? clamp01(patch.amount)
          : current.amount,
      catchUp: patch.catchUp ?? current.catchUp,
    };
    this.stabilizationOverride = next;
    this.stabilizationByBrush[this.activeBrushId] = { ...next };
    this.persist();
  }

  adjustStabilizationAmount(delta: number): void {
    if (!Number.isFinite(delta)) return;
    this.setStabilization({ amount: this.stabilization.amount + delta });
  }

  resetStabilization(): void {
    delete this.stabilizationByBrush[this.activeBrushId];
    this.stabilizationOverride = null;
    this.persist();
  }

  setShowRope(showRope: boolean): void {
    this.showRope = showRope;
    this.persist();
  }

  setAdjustAfterImport(adjust: boolean): void {
    this.adjustAfterImport = adjust;
    this.persistAdjustAfterImport();
  }

  /** Re-applies the saved override for the active brush after a brush switch. */
  private loadBrushStabilization(): void {
    const stored = this.stabilizationByBrush[this.activeBrushId];
    this.stabilizationOverride = stored ? { ...stored } : null;
  }

  /** Restores the active brush's remembered size, or its preset default. */
  private loadBrushSize(): void {
    const stored = this.sizeByBrush[this.activeBrushId];
    this.sizeValue =
      stored !== undefined
        ? stored
        : getBrushPreset(this.activeBrushId).size.default;
  }

  private restore(): void {
    this.restoreStabilization();
    this.restoreSizes();
    this.restoreAdjustAfterImport();
    this.restoreEyedropperOptions();
  }

  private restoreStabilization(): void {
    if (typeof localStorage === "undefined") return;

    try {
      const text = localStorage.getItem(STORAGE_KEY);
      if (!text) return;

      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) return;

      if (typeof parsed.showRope === "boolean") {
        this.showRope = parsed.showRope;
      }

      if (isRecord(parsed.overrides)) {
        for (const id of Object.keys(parsed.overrides)) {
          const settings = parseSettings(parsed.overrides[id]);
          if (settings) this.stabilizationByBrush[id] = settings;
        }
      } else {
        // Older builds stored a single global override; keep it for the
        // brush that was active when it was written.
        const legacy = parseSettings(parsed.override);
        if (legacy) this.stabilizationByBrush[this.activeBrushId] = legacy;
      }

      this.loadBrushStabilization();
    } catch {
      // Ignore missing, blocked, or malformed storage.
    }
  }

  private restoreSizes(): void {
    if (typeof localStorage === "undefined") return;

    try {
      const text = localStorage.getItem(SIZES_KEY);
      if (!text) return;

      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) return;

      for (const id of Object.keys(parsed)) {
        const value = parsed[id];
        if (typeof value === "number" && Number.isFinite(value)) {
          this.sizeByBrush[id] = clampSize(value);
        }
      }

      this.loadBrushSize();
    } catch {
      // Ignore missing, blocked, or malformed storage.
    }
  }

  private restoreAdjustAfterImport(): void {
    if (typeof localStorage === "undefined") return;

    try {
      const text = localStorage.getItem(ADJUST_AFTER_IMPORT_KEY);
      if (text === null) return;
      this.adjustAfterImport = text === "1";
    } catch {
      // Ignore missing, blocked, or malformed storage.
    }
  }

  private persistAdjustAfterImport(): void {
    if (typeof localStorage === "undefined") return;

    try {
      localStorage.setItem(
        ADJUST_AFTER_IMPORT_KEY,
        this.adjustAfterImport ? "1" : "0",
      );
    } catch {
      // Storage may be full or blocked; the session still works.
    }
  }

  private persist(): void {
    if (typeof localStorage === "undefined") return;

    try {
      const overrides: Record<string, StabilizerSettings> = {};
      for (const id of Object.keys(this.stabilizationByBrush)) {
        const settings = this.stabilizationByBrush[id];
        overrides[id] = {
          mode: settings.mode,
          amount: settings.amount,
          catchUp: settings.catchUp,
        };
      }

      const value: StoredStabilization = {
        overrides,
        showRope: this.showRope,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    } catch {
      // Storage may be full or blocked; the session still works.
    }
  }

  private persistSizes(): void {
    if (typeof localStorage === "undefined") return;

    try {
      localStorage.setItem(SIZES_KEY, JSON.stringify(this.sizeByBrush));
    } catch {
      // Storage may be full or blocked; the session still works.
    }
  }

  private restoreEyedropperOptions(): void {
    if (typeof localStorage === "undefined") return;

    try {
      const text = localStorage.getItem(EYEDROPPER_KEY);
      if (!text) return;

      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) return;

      if (typeof parsed.holdToPick === "boolean") {
        this.holdToPick = parsed.holdToPick;
      }
      if (typeof parsed.barrelButtonPicks === "boolean") {
        this.barrelButtonPicks = parsed.barrelButtonPicks;
      }
    } catch {
      // Ignore missing, blocked, or malformed storage.
    }
  }

  private persistEyedropperOptions(): void {
    if (typeof localStorage === "undefined") return;

    try {
      localStorage.setItem(
        EYEDROPPER_KEY,
        JSON.stringify({
          holdToPick: this.holdToPick,
          barrelButtonPicks: this.barrelButtonPicks,
        }),
      );
    } catch {
      // Storage may be full or blocked; the session still works.
    }
  }
}

export const tools = new ToolState();
