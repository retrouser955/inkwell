import { GRAIN_TEXTURE_SIZE, getGrainTexture } from "./brushes/grain";
import { mulberry32 } from "./brushes/random";
import { getTipMask, getTintedTip, type TipMask } from "./brushes/tips";
import type {
  BrushPreset,
  GrainVariant,
  PressureCurve,
  TipKind,
} from "./brushes/types";
import type { RGB } from "./color";
import type { Document, Layer } from "./document";
import { StrokeEntry } from "./history";
import type { History, Rect } from "./history";
import { markLayerDirty } from "./layer";
import { perf } from "./perf";
import type { StrokePreviewSink } from "./renderer";
import type { StabilizerSettings } from "./stabilizer";

export type BrushMode = "brush" | "eraser";

const MIN_STAMP_SIZE = 0.5;
const MIN_SPACING = 0.5;
const FOLLOW_ANGLE_SMOOTHING = 0.2;
const DIRECT_TEMP_PADDING = 4;
const BLUR_STRENGTH_RATIO = 0.15;
const REPLAY_STRIDE = 10;
const REPLAY_INITIAL_STAMPS = 2048;

const blurFilterCache: string[] = [];

export class BrushEngine {
  preset: BrushPreset;
  /** User size in document pixels. */
  size: number;
  /** User stroke opacity, applied once when the stroke is composited. */
  opacity: number;
  /** Live stabilizer override; input configures the stabilizer from this. */
  readonly stabilization: StabilizerSettings;
  /** Ink color in sRGB bytes, fed by ColorState.rgb. */
  color: RGB = { r: 26, g: 26, b: 26 };
  mode: BrushMode = "brush";

  private readonly document: Document;
  private readonly history: History;
  private readonly onChange: () => void;
  private readonly onNotice: (message: string) => void;
  private readonly onStrokeCommit: () => void;
  private readonly strokeSink: StrokePreviewSink | null;
  private readonly strokeContext: OffscreenCanvasRenderingContext2D;
  private gpuPreviewActive = false;
  private replayStamps = new Float32Array(
    REPLAY_INITIAL_STAMPS * REPLAY_STRIDE,
  );
  private replayCount = 0;
  private replayInitialTip: TipMask | null = null;
  private replayCurrentTip: TipMask | null = null;
  private readonly replayTipChanges: Array<{ at: number; mask: TipMask }> =
    [];
  private grainedContext: OffscreenCanvasRenderingContext2D | null = null;
  private clippedContext: OffscreenCanvasRenderingContext2D | null = null;
  private cachedLayerCanvas: OffscreenCanvas | null = null;
  private cachedLayerContext: OffscreenCanvasRenderingContext2D | null = null;

  private tipMask: TipMask | null = null;
  private tipMaskKind: TipKind | null = null;
  private tipMaskSize = -1;
  private tipMaskHardness = -1;
  private tipMaskRoundness = -1;
  private tipMaskSeed = -1;
  private tintCanvas: OffscreenCanvas | null = null;
  private tintCanvasMask: TipMask | null = null;
  private tintCanvasColor = "";
  private tintColorCss = "rgb(26, 26, 26)";
  private tintColorR = 26;
  private tintColorG = 26;
  private tintColorB = 26;

  private grainActive = false;
  private grainIntensity = 0;
  private grainPattern: CanvasPattern | null = null;
  private grainPatternVariant: GrainVariant | null = null;

  private directTool: "smudge" | "blur" | null = null;
  private carriedCanvas: OffscreenCanvas | null = null;
  private carriedContext: OffscreenCanvasRenderingContext2D | null = null;
  private carriedSize = 0;
  private carriedReady = false;
  private toolTempCanvas: OffscreenCanvas | null = null;
  private toolTempContext: OffscreenCanvasRenderingContext2D | null = null;
  private toolTempSize = 0;
  private layerBackupCanvas: OffscreenCanvas | null = null;
  private layerBackupContext: OffscreenCanvasRenderingContext2D | null = null;

  private active = false;
  private previousDocX = 0;
  private previousDocY = 0;
  private previousPressure = 0;
  private previousTiltX = 0;
  private previousTiltY = 0;
  private distanceToNextStamp = 0;
  private spacingDoc = 0;
  private strokeAngle = 0;
  private targetStrokeAngle = 0;
  private hasStrokeAngle = false;
  private random: () => number = () => 0.5;
  private strokeSeed = 1;

  private dirtyValid = false;
  private dirtyMinDocX = 0;
  private dirtyMinDocY = 0;
  private dirtyMaxDocX = 0;
  private dirtyMaxDocY = 0;

  private batchDirtyValid = false;
  private batchDirtyMinDocX = 0;
  private batchDirtyMinDocY = 0;
  private batchDirtyMaxDocX = 0;
  private batchDirtyMaxDocY = 0;

  /** Stroke rect kept so the next lift clears only the previous footprint. */
  private lastStrokeRect: Rect | null = null;

  private batchOpen = false;
  private readonly batchRectScratch: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private readonly strokeRectScratch: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private readonly dirtyRectScratch: Rect = { x: 0, y: 0, width: 0, height: 0 };

  constructor(
    document: Document,
    preset: BrushPreset,
    history: History,
    onChange: () => void,
    onNotice: (message: string) => void,
    onStrokeCommit: () => void = () => {},
    strokeSink: StrokePreviewSink | null = null,
  ) {
    const strokeContext = document.strokeCanvas.getContext("2d");
    if (!strokeContext) {
      throw new Error("Stroke canvas 2D context is not available.");
    }

    this.document = document;
    this.preset = preset;
    this.size = preset.size.default;
    this.opacity = preset.opacity.default;
    this.stabilization = {
      mode: preset.stabilization.mode,
      amount: preset.stabilization.amount,
      catchUp: preset.stabilization.catchUp,
    };
    this.history = history;
    this.onChange = onChange;
    this.onNotice = onNotice;
    this.onStrokeCommit = onStrokeCommit;
    this.strokeSink = strokeSink;
    this.strokeContext = strokeContext;
  }

  private ensureGrainedContext(): OffscreenCanvasRenderingContext2D | null {
    if (this.grainedContext) return this.grainedContext;
    this.grainedContext =
      this.document.grainedStrokeCanvas.getContext("2d");
    return this.grainedContext;
  }

  private ensureClippedContext(): OffscreenCanvasRenderingContext2D | null {
    if (this.clippedContext) return this.clippedContext;
    this.clippedContext =
      this.document.clippedStrokeCanvas.getContext("2d");
    return this.clippedContext;
  }

  /** Caches the active layer's 2D context across direct-tool stamps. */
  private activeLayerContext(): OffscreenCanvasRenderingContext2D | null {
    const canvas = this.document.activeLayer.canvas;
    if (this.cachedLayerCanvas !== canvas) {
      this.cachedLayerCanvas = canvas;
      this.cachedLayerContext = canvas.getContext("2d");
    }
    return this.cachedLayerContext;
  }

  /** Returns false when the active layer refuses the stroke. */
  begin(
    docX: number,
    docY: number,
    pressure: number,
    tiltX: number,
    tiltY: number,
  ): boolean {
    if (this.active) this.end();

    if (!this.canPaintActiveLayer()) return false;

    this.active = true;
    this.batchOpen = false;
    this.document.strokeGeneration++;
    this.directTool =
      this.preset.blend === "smudge"
        ? "smudge"
        : this.preset.blend === "blur"
          ? "blur"
          : null;
    this.document.strokeActive = true;
    this.document.strokeOpacity = clamp01(this.opacity);
    this.document.strokeErases = this.strokeWillErase();
    this.document.strokeClipped = false;
    this.clearStrokeBuffers(this.lastStrokeRect);
    this.lastStrokeRect = null;
    this.document.clearStrokeDirty();

    this.random = mulberry32(this.strokeSeed);
    this.strokeSeed = (this.strokeSeed + 1) >>> 0;

    this.previousDocX = docX;
    this.previousDocY = docY;
    this.previousPressure = clamp01(pressure);
    this.previousTiltX = tiltX;
    this.previousTiltY = tiltY;
    this.distanceToNextStamp = 0;
    this.spacingDoc = this.spacingDistance();
    this.strokeAngle = 0;
    this.targetStrokeAngle = 0;
    this.hasStrokeAngle = false;
    this.dirtyValid = false;
    this.batchDirtyValid = false;
    if (this.directTool) {
      this.prepareDirectStroke();
    } else {
      this.prepareGrain();
    }

    this.gpuPreviewActive = false;
    if (
      this.strokeSink !== null &&
      this.directTool === null &&
      !this.grainActive &&
      this.document.selection.isEmpty()
    ) {
      this.gpuPreviewActive = true;
      this.clearGpuReplay();
      this.strokeSink.begin();
    }

    this.stamp(docX, docY, this.previousPressure, tiltX, tiltY);
    this.distanceToNextStamp = this.spacingDoc;
    const rect = this.applyGrain();
    if (!this.directTool) this.updateClippedStroke(rect);
    this.onChange();
    return true;
  }

  private canPaintActiveLayer(): boolean {
    const layer = this.document.activeLayer;
    const guardReason = this.document.layerEditGuard?.(layer.id);
    if (guardReason) {
      this.onNotice(guardReason);
      return false;
    }
    if (layer.locked) {
      this.onNotice("Layer is locked");
      return false;
    }
    if (!layer.visible) {
      this.onNotice("Layer is hidden");
      return false;
    }
    if (layer.alphaLock && this.strokeWillErase()) {
      this.onNotice("Alpha lock blocks erasing");
      return false;
    }
    return true;
  }

  private strokeWillErase(): boolean {
    return (
      this.preset.blend !== "smudge" &&
      this.preset.blend !== "blur" &&
      (this.mode === "eraser" || this.preset.blend === "erase")
    );
  }

  private commitOperation(layer: Layer): GlobalCompositeOperation {
    if (this.document.strokeErases) return "destination-out";
    if (layer.alphaLock) return "source-atop";
    return this.preset.blend === "multiply" ? "multiply" : "source-over";
  }

  /**
   * Groups several `extend` calls (for example every coalesced sample and
   * stabilizer output of one pointer event) so grain, selection clipping, and
   * change notifications run once over the unioned dirty rectangle.
   */
  beginBatch(): void {
    this.batchOpen = true;
  }

  endBatch(): void {
    if (!this.batchOpen) return;
    this.batchOpen = false;
    if (!this.active) return;

    this.document.strokeOpacity = clamp01(this.opacity);
    const rect = this.applyGrain();
    if (!this.directTool) this.updateClippedStroke(rect);
    this.onChange();
  }

  extend(
    docX: number,
    docY: number,
    pressure: number,
    tiltX: number,
    tiltY: number,
  ): void {
    if (!this.active) return;

    const clampedPressure = clamp01(pressure);

    this.stampSegment(
      this.previousDocX,
      this.previousDocY,
      this.previousPressure,
      this.previousTiltX,
      this.previousTiltY,
      docX,
      docY,
      clampedPressure,
      tiltX,
      tiltY,
    );

    this.previousDocX = docX;
    this.previousDocY = docY;
    this.previousPressure = clampedPressure;
    this.previousTiltX = tiltX;
    this.previousTiltY = tiltY;
    if (this.batchOpen) return;

    this.document.strokeOpacity = clamp01(this.opacity);
    const rect = this.applyGrain();
    if (!this.directTool) this.updateClippedStroke(rect);

    this.onChange();
  }

  end(): void {
    if (!this.active) return;

    const erases = this.strokeWillErase();
    const directTool = this.directTool !== null;
    let committed = false;

    if (this.gpuPreviewActive) {
      this.gpuPreviewActive = false;
      const rawRect = this.strokeRect();
      let copied = false;
      if (rawRect && this.strokeSink) {
        copied = this.strokeSink.finishInto(rawRect, this.document.strokeCanvas);
      } else {
        this.strokeSink?.cancel();
      }
      if (copied) {
        this.clearGpuReplay();
      } else {
        // Context lost or readback unavailable: rebuild the stroke buffer
        // from the recorded stamp parameters so the commit still succeeds.
        this.replayGpuStrokeToCanvas();
      }
    }

    if (directTool) {
      this.finishDirectStroke();
    } else {
      const rect = this.applyGrain();
      this.updateClippedStroke(rect);
      committed = this.composite();
    }

    this.active = false;
    // Recents track ink only: erasers and smudge/blur do not deposit color.
    if (committed && !erases && !directTool) this.onStrokeCommit();
    this.onChange();
  }

  /**
   * Drops an in-progress stroke without pushing history or notifying the
   * document. Normal strokes only exist in the stroke buffers; direct tools are
   * restored from the full-layer backup taken at pointerdown.
   */
  cancel(): boolean {
    if (!this.active) return false;

    if (this.gpuPreviewActive) {
      this.gpuPreviewActive = false;
      this.strokeSink?.cancel();
      this.clearGpuReplay();
    }

    const layer = this.document.activeLayer;

    if (this.directTool !== null) {
      const layerContext = layer.canvas.getContext("2d");
      const backup = this.layerBackupCanvas;
      if (layerContext && backup) {
        layerContext.save();
        layerContext.setTransform(1, 0, 0, 1, 0, 0);
        layerContext.globalAlpha = 1;
        layerContext.globalCompositeOperation = "source-over";
        layerContext.clearRect(0, 0, this.document.width, this.document.height);
        layerContext.drawImage(backup, 0, 0);
        layerContext.restore();
      }
      markLayerDirty(layer);
      this.document.notifyPixelsChanged(layer.id, {
        x: 0,
        y: 0,
        width: this.document.width,
        height: this.document.height,
      });
    } else {
      this.clearStrokeBuffers(this.strokeRect());
      // The renderer's composite cache already contains this preview. Bumping
      // the layer version invalidates it without a document change event.
      markLayerDirty(layer);
    }

    this.active = false;
    this.directTool = null;
    this.lastStrokeRect = null;
    this.grainActive = false;
    this.batchDirtyValid = false;
    this.dirtyValid = false;
    this.carriedReady = false;
    this.document.strokeActive = false;
    this.document.strokeGrained = false;
    this.document.strokeClipped = false;
    this.document.strokeOpacity = 1;
    this.document.strokeErases = false;
    this.document.clearStrokeDirty();
    return true;
  }

  private composite(): boolean {
    const layer = this.document.activeLayer;
    const layerContext = layer.canvas.getContext("2d");
    const rawRect = this.strokeRect();
    this.lastStrokeRect = rawRect;

    const rect = this.dirtyRect();
    const strokeCanvas = this.document.strokeClipped
      ? this.document.clippedStrokeCanvas
      : this.document.strokeGrained
        ? this.document.grainedStrokeCanvas
        : this.document.strokeCanvas;

    let committed = false;

    if (layerContext && rect) {
      const before = layerContext.getImageData(
        rect.x,
        rect.y,
        rect.width,
        rect.height,
      );

      // Drawing the stroke straight onto the layer with the same alpha and
      // operation matches the old copy-to-temp-and-replace path, without the
      // extra full-rect copy and putImageData upload.
      layerContext.save();
      layerContext.setTransform(1, 0, 0, 1, 0, 0);
      layerContext.globalAlpha = clamp01(this.document.strokeOpacity);
      layerContext.globalCompositeOperation = this.commitOperation(layer);
      layerContext.drawImage(
        strokeCanvas,
        rect.x,
        rect.y,
        rect.width,
        rect.height,
        rect.x,
        rect.y,
        rect.width,
        rect.height,
      );
      layerContext.restore();

      markLayerDirty(layer);
      this.document.notifyPixelsChanged(
        layer.id,
        rect,
        this.document.strokeTiles,
        this.document.strokeTileCount,
      );
      // The after-state is captured lazily on first undo, so committing does
      // not read the dirty rect back a second time.
      this.history.push(
        new StrokeEntry(this.document, layer.id, rect, before),
      );
      committed = true;
    }

    this.document.strokeActive = false;
    this.document.strokeGrained = false;
    this.document.strokeClipped = false;
    this.document.strokeOpacity = 1;
    this.document.strokeErases = false;
    this.document.clearStrokeDirty();
    this.grainActive = false;
    this.batchDirtyValid = false;

    return committed;
  }

  /**
   * Clears only the previous stroke footprint before a new stroke. Buffers
   * are not cleared full size, and stale pixels are never drawn because the
   * renderer only reads them while a stroke is active.
   */
  private clearStrokeBuffers(rect: Rect | null): void {
    if (!rect) return;
    this.clearBuffer(this.strokeContext, rect);
    if (this.grainedContext) this.clearBuffer(this.grainedContext, rect);
    if (this.clippedContext) this.clearBuffer(this.clippedContext, rect);
  }

  private clearBuffer(
    context: OffscreenCanvasRenderingContext2D,
    rect: Rect,
  ): void {
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.clearRect(rect.x, rect.y, rect.width, rect.height);
    context.restore();
  }

  /**
   * Copies the current stroke buffer for one dirty batch into the clipped
   * buffer and multiplies it by the selection mask. Only the batch rectangle
   * is touched, so long strokes never re-mask earlier pixels.
   */
  private updateClippedStroke(rect: Rect | null): void {
    if (this.document.selection.isEmpty()) {
      this.document.strokeClipped = false;
      return;
    }

    if (!rect) return;

    const bounds = this.document.selection.bounds;
    if (!bounds) {
      this.document.strokeClipped = false;
      return;
    }

    const x = Math.max(rect.x, bounds.x);
    const y = Math.max(rect.y, bounds.y);
    const right = Math.min(rect.x + rect.width, bounds.x + bounds.w);
    const bottom = Math.min(rect.y + rect.height, bounds.y + bounds.h);
    if (right <= x || bottom <= y) {
      this.document.strokeClipped = true;
      return;
    }
    const width = right - x;
    const height = bottom - y;

    const context = this.ensureClippedContext();
    if (!context) return;
    const source = this.document.strokeGrained
      ? this.document.grainedStrokeCanvas
      : this.document.strokeCanvas;

    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "copy";
    context.filter = "none";
    context.beginPath();
    context.rect(x, y, width, height);
    context.clip();
    context.drawImage(source, x, y, width, height, x, y, width, height);
    context.restore();

    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "destination-in";
    context.filter = "none";
    context.drawImage(
      this.document.selection.mask,
      x,
      y,
      width,
      height,
      x,
      y,
      width,
      height,
    );
    context.restore();

    this.document.strokeClipped = true;
  }

  private stampSegment(
    fromDocX: number,
    fromDocY: number,
    fromPressure: number,
    fromTiltX: number,
    fromTiltY: number,
    toDocX: number,
    toDocY: number,
    toPressure: number,
    toTiltX: number,
    toTiltY: number,
  ): void {
    const deltaX = toDocX - fromDocX;
    const deltaY = toDocY - fromDocY;
    const lengthSquared = deltaX * deltaX + deltaY * deltaY;
    if (lengthSquared < 1e-12) return;

    this.targetStrokeAngle = Math.atan2(deltaY, deltaX);

    const length = Math.sqrt(lengthSquared);
    let travelled = 0;

    while (this.distanceToNextStamp <= length - travelled) {
      const t = (travelled + this.distanceToNextStamp) / length;
      const pressure =
        fromPressure + (toPressure - fromPressure) * t;
      const tiltX = fromTiltX + (toTiltX - fromTiltX) * t;
      const tiltY = fromTiltY + (toTiltY - fromTiltY) * t;
      this.stamp(
        fromDocX + deltaX * t,
        fromDocY + deltaY * t,
        pressure,
        tiltX,
        tiltY,
      );

      travelled += this.distanceToNextStamp;
      this.distanceToNextStamp = this.spacingDoc;
    }

    this.distanceToNextStamp -= length - travelled;
    if (this.distanceToNextStamp < 0) this.distanceToNextStamp = 0;
  }

  private stamp(
    docX: number,
    docY: number,
    pressure: number,
    tiltX: number,
    tiltY: number,
  ): void {
    this.ensureTip();

    const mask = this.tipMask;
    if (!mask) return;
    if (perf.enabled) perf.recordStamp();

    const dynamics = this.preset.dynamics;
    const effectiveSize = this.effectiveSize(pressure, tiltX, tiltY);
    const rotation = this.stampAngle();
    const roundness = clamp(this.preset.tip.roundness, 0.05, 1);

    let stampDocX = docX;
    let stampDocY = docY;
    if (dynamics.scatter > 0) {
      const scatterAngle = this.random() * Math.PI * 2;
      const scatterDistance =
        this.random() * clamp01(dynamics.scatter) * effectiveSize;
      stampDocX += Math.cos(scatterAngle) * scatterDistance;
      stampDocY += Math.sin(scatterAngle) * scatterDistance;
    }

    this.expandDirtyBounds(stampDocX, stampDocY, effectiveSize);
    const half = effectiveSize * 0.5 + 1;
    this.document.expandStrokeDirty(
      stampDocX - half,
      stampDocY - half,
      stampDocX + half,
      stampDocY + half,
    );
    if (!this.directTool) {
      this.expandBatchDirty(stampDocX, stampDocY, effectiveSize);
    }

    if (this.directTool === "smudge") {
      this.smudgeStamp(
        mask,
        stampDocX,
        stampDocY,
        pressure,
        effectiveSize,
        rotation,
        roundness,
      );
      return;
    }
    if (this.directTool === "blur") {
      this.blurStamp(
        mask,
        stampDocX,
        stampDocY,
        effectiveSize,
        rotation,
        roundness,
      );
      return;
    }

    if (this.gpuPreviewActive && this.strokeSink) {
      const flow = this.effectiveFlow(pressure);
      const cos = Math.cos(rotation);
      const sin = Math.sin(rotation);
      const drawHeight = effectiveSize;
      const drawWidth = effectiveSize * roundness;
      const ink = this.color;
      this.strokeSink.addStamp(
        mask.canvas,
        mask.key,
        mask.size,
        stampDocX,
        stampDocY,
        drawWidth,
        drawHeight,
        cos,
        sin,
        flow,
        ink.r,
        ink.g,
        ink.b,
      );
      this.recordReplayStamp(
        mask,
        stampDocX,
        stampDocY,
        drawWidth,
        drawHeight,
        cos,
        sin,
        flow,
        ink.r,
        ink.g,
        ink.b,
      );
      return;
    }

    const tint = this.tintedTip(mask);
    const scale = effectiveSize / mask.size;
    const drawHeight = tint.height * scale;
    const drawWidth = drawHeight * roundness;
    const context = this.strokeContext;

    context.globalAlpha = this.effectiveFlow(pressure);
    if (rotation === 0) {
      context.drawImage(
        tint,
        stampDocX - drawWidth * 0.5,
        stampDocY - drawHeight * 0.5,
        drawWidth,
        drawHeight,
      );
    } else {
      // The stroke buffer context stays at identity between stamps, so set
      // the stamp matrix directly instead of save/rotate/restore per stamp.
      const cos = Math.cos(rotation);
      const sin = Math.sin(rotation);
      context.setTransform(cos, sin, -sin, cos, stampDocX, stampDocY);
      context.drawImage(
        tint,
        -drawWidth * 0.5,
        -drawHeight * 0.5,
        drawWidth,
        drawHeight,
      );
      context.setTransform(1, 0, 0, 1, 0, 0);
    }
    context.globalAlpha = 1;
  }

  private clearGpuReplay(): void {
    this.replayCount = 0;
    this.replayInitialTip = null;
    this.replayCurrentTip = null;
    this.replayTipChanges.length = 0;
  }

  private recordReplayStamp(
    mask: TipMask,
    docX: number,
    docY: number,
    drawWidth: number,
    drawHeight: number,
    cos: number,
    sin: number,
    flow: number,
    red: number,
    green: number,
    blue: number,
  ): void {
    if (this.replayInitialTip === null) {
      this.replayInitialTip = mask;
      this.replayCurrentTip = mask;
    } else if (this.replayCurrentTip !== mask) {
      this.replayTipChanges.push({ at: this.replayCount, mask });
      this.replayCurrentTip = mask;
    }

    const needed = (this.replayCount + 1) * REPLAY_STRIDE;
    if (needed > this.replayStamps.length) {
      let size = this.replayStamps.length;
      while (size < needed) size *= 2;
      const next = new Float32Array(size);
      next.set(this.replayStamps.subarray(0, this.replayCount * REPLAY_STRIDE));
      this.replayStamps = next;
    }

    const base = this.replayCount * REPLAY_STRIDE;
    const data = this.replayStamps;
    data[base] = docX;
    data[base + 1] = docY;
    data[base + 2] = drawWidth;
    data[base + 3] = drawHeight;
    data[base + 4] = cos;
    data[base + 5] = sin;
    data[base + 6] = flow;
    data[base + 7] = red;
    data[base + 8] = green;
    data[base + 9] = blue;
    this.replayCount++;
  }

  private replayGpuStrokeToCanvas(): void {
    const initialTip = this.replayInitialTip;
    const count = this.replayCount;
    const data = this.replayStamps;
    const changes = this.replayTipChanges;
    if (count === 0 || initialTip === null) {
      this.clearGpuReplay();
      return;
    }

    const context = this.strokeContext;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.imageSmoothingEnabled = true;

    let tip = initialTip;
    let changeIndex = 0;
    let currentCss = "";
    let tint: OffscreenCanvas | null = null;

    for (let i = 0; i < count; i++) {
      while (changeIndex < changes.length && changes[changeIndex].at === i) {
        tip = changes[changeIndex].mask;
        changeIndex++;
        currentCss = "";
        tint = null;
      }

      const base = i * REPLAY_STRIDE;
      const docX = data[base];
      const docY = data[base + 1];
      const drawWidth = data[base + 2];
      const drawHeight = data[base + 3];
      const cos = data[base + 4];
      const sin = data[base + 5];
      const flow = clamp01(data[base + 6]);
      const r = Math.round(data[base + 7]);
      const g = Math.round(data[base + 8]);
      const b = Math.round(data[base + 9]);
      const css = `rgb(${r}, ${g}, ${b})`;
      if (tint === null || css !== currentCss) {
        currentCss = css;
        tint = getTintedTip(tip, css);
      }

      context.globalAlpha = flow;
      if (cos === 1 && sin === 0) {
        context.drawImage(
          tint,
          docX - drawWidth * 0.5,
          docY - drawHeight * 0.5,
          drawWidth,
          drawHeight,
        );
      } else {
        context.setTransform(cos, sin, -sin, cos, docX, docY);
        context.drawImage(
          tint,
          -drawWidth * 0.5,
          -drawHeight * 0.5,
          drawWidth,
          drawHeight,
        );
        context.setTransform(1, 0, 0, 1, 0, 0);
      }
    }
    context.globalAlpha = 1;
    context.setTransform(1, 0, 0, 1, 0, 0);
    this.clearGpuReplay();
  }

  private prepareDirectStroke(): void {
    this.document.strokeGrained = false;
    this.grainActive = false;
    this.batchDirtyValid = false;
    this.carriedReady = false;

    if (!this.ensureLayerBackup()) {
      this.directTool = null;
      return;
    }

    const backupContext = this.layerBackupContext;
    if (!backupContext) {
      this.directTool = null;
      return;
    }

    const width = this.document.width;
    const height = this.document.height;
    backupContext.globalCompositeOperation = "source-over";
    backupContext.globalAlpha = 1;
    backupContext.clearRect(0, 0, width, height);
    backupContext.drawImage(this.document.activeLayer.canvas, 0, 0);

    const tempSize = this.directTempSize();
    if (!this.ensureToolTemp(tempSize)) {
      this.directTool = null;
      return;
    }

    if (this.directTool === "smudge") {
      if (!this.ensureCarried(tempSize)) {
        this.directTool = null;
        return;
      }
      this.carriedContext?.clearRect(
        0,
        0,
        this.carriedSize,
        this.carriedSize,
      );
    }
  }

  private ensureLayerBackup(): boolean {
    const width = this.document.width;
    const height = this.document.height;

    if (
      this.layerBackupCanvas &&
      this.layerBackupCanvas.width === width &&
      this.layerBackupCanvas.height === height &&
      this.layerBackupContext
    ) {
      return true;
    }

    this.layerBackupCanvas = new OffscreenCanvas(width, height);
    this.layerBackupContext = this.layerBackupCanvas.getContext("2d");
    return this.layerBackupContext !== null;
  }

  private directTempSize(): number {
    const tilt = Math.max(0, this.preset.dynamics.tiltToSize);
    const wanted =
      Math.ceil(Math.max(1, this.size) * (1 + tilt)) +
      DIRECT_TEMP_PADDING;
    const limit = Math.max(this.document.width, this.document.height);
    return Math.max(8, Math.min(wanted, limit));
  }

  private ensureToolTemp(size: number): boolean {
    if (
      this.toolTempCanvas &&
      this.toolTempContext &&
      this.toolTempSize >= size
    ) {
      return true;
    }

    this.toolTempCanvas = new OffscreenCanvas(size, size);
    this.toolTempContext = this.toolTempCanvas.getContext("2d");
    this.toolTempSize = size;
    return this.toolTempContext !== null;
  }

  private ensureCarried(size: number): boolean {
    if (
      this.carriedCanvas &&
      this.carriedContext &&
      this.carriedSize >= size
    ) {
      return true;
    }

    this.carriedCanvas = new OffscreenCanvas(size, size);
    this.carriedContext = this.carriedCanvas.getContext("2d");
    this.carriedSize = size;
    return this.carriedContext !== null;
  }

  private smudgeStamp(
    mask: TipMask,
    docX: number,
    docY: number,
    pressure: number,
    effectiveSize: number,
    rotation: number,
    roundness: number,
  ): void {
    const layerContext = this.activeLayerContext();
    const carried = this.carriedCanvas;
    const temp = this.toolTempCanvas;
    const tempContext = this.toolTempContext;
    if (!layerContext || !carried || !temp || !tempContext) return;

    const drawHeight = effectiveSize;
    const drawWidth = effectiveSize * roundness;
    if (
      drawWidth <= 0 ||
      drawHeight <= 0 ||
      drawWidth > this.toolTempSize ||
      drawHeight > this.toolTempSize
    ) {
      return;
    }

    if (!this.carriedReady) {
      this.sampleCarried(docX, docY, drawWidth, drawHeight, 1);
      this.carriedReady = true;
    }

    tempContext.globalCompositeOperation = "source-over";
    tempContext.globalAlpha = 1;
    tempContext.filter = "none";
    tempContext.clearRect(0, 0, drawWidth, drawHeight);
    tempContext.drawImage(carried, 0, 0, drawWidth, drawHeight);
    tempContext.globalCompositeOperation = "destination-in";
    tempContext.drawImage(mask.canvas, 0, 0, drawWidth, drawHeight);
    tempContext.globalCompositeOperation = "source-over";
    this.clipStampToSelection(
      tempContext,
      docX,
      docY,
      drawWidth,
      drawHeight,
    );

    const alpha = clamp01(
      this.effectiveFlow(pressure) * clamp01(this.opacity),
    );
    if (alpha > 0) {
      this.drawDirectStamp(
        layerContext,
        temp,
        drawWidth,
        drawHeight,
        docX,
        docY,
        rotation,
        alpha,
      );
    }

    this.sampleCarried(
      docX,
      docY,
      drawWidth,
      drawHeight,
      1 - clamp01(this.preset.strength),
    );
  }

  private blurStamp(
    mask: TipMask,
    docX: number,
    docY: number,
    effectiveSize: number,
    rotation: number,
    roundness: number,
  ): void {
    const layerContext = this.activeLayerContext();
    const temp = this.toolTempCanvas;
    const tempContext = this.toolTempContext;
    if (!layerContext || !temp || !tempContext) return;

    const drawHeight = effectiveSize;
    const drawWidth = effectiveSize * roundness;
    if (
      drawWidth <= 0 ||
      drawHeight <= 0 ||
      drawWidth > this.toolTempSize ||
      drawHeight > this.toolTempSize
    ) {
      return;
    }

    const alpha = clamp01(this.opacity);
    if (alpha <= 0) return;

    const radius =
      clamp01(this.preset.strength) *
      effectiveSize *
      BLUR_STRENGTH_RATIO;
    const sourceX = docX - drawWidth * 0.5;
    const sourceY = docY - drawHeight * 0.5;

    tempContext.globalCompositeOperation = "source-over";
    tempContext.globalAlpha = 1;
    tempContext.filter = "none";
    tempContext.clearRect(0, 0, drawWidth, drawHeight);
    tempContext.filter = radius >= 0.5 ? blurFilter(radius) : "none";
    tempContext.drawImage(
      this.document.activeLayer.canvas,
      sourceX,
      sourceY,
      drawWidth,
      drawHeight,
      0,
      0,
      drawWidth,
      drawHeight,
    );
    tempContext.filter = "none";
    tempContext.globalCompositeOperation = "destination-in";
    tempContext.drawImage(mask.canvas, 0, 0, drawWidth, drawHeight);
    tempContext.globalCompositeOperation = "source-over";
    this.clipStampToSelection(
      tempContext,
      docX,
      docY,
      drawWidth,
      drawHeight,
    );

    this.drawDirectStamp(
      layerContext,
      temp,
      drawWidth,
      drawHeight,
      docX,
      docY,
      rotation,
      alpha,
    );
  }

  /**
   * Multiplies a direct-tool stamp by the selection mask before it touches
   * the layer. The full mask is drawn with a translated transform so stamp
   * areas hanging off the document edge still line up.
   */
  private clipStampToSelection(
    context: OffscreenCanvasRenderingContext2D,
    docX: number,
    docY: number,
    width: number,
    height: number,
  ): void {
    if (this.document.selection.isEmpty()) return;

    const sourceX = docX - width * 0.5;
    const sourceY = docY - height * 0.5;
    const left = Math.max(0, Math.floor(sourceX));
    const top = Math.max(0, Math.floor(sourceY));
    const right = Math.min(this.document.width, Math.ceil(sourceX + width));
    const bottom = Math.min(this.document.height, Math.ceil(sourceY + height));

    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "destination-in";
    context.filter = "none";
    if (right <= left || bottom <= top) {
      context.clearRect(0, 0, width, height);
    } else {
      // Only read the stamp-sized piece of the document mask.
      context.drawImage(
        this.document.selection.mask,
        left,
        top,
        right - left,
        bottom - top,
        left - sourceX,
        top - sourceY,
        right - left,
        bottom - top,
      );
    }
    context.restore();
  }

  private drawDirectStamp(
    layerContext: OffscreenCanvasRenderingContext2D,
    temp: OffscreenCanvas,
    drawWidth: number,
    drawHeight: number,
    docX: number,
    docY: number,
    rotation: number,
    alpha: number,
  ): void {
    const layer = this.document.activeLayer;
    layerContext.save();
    if (layer.alphaLock) {
      layerContext.globalCompositeOperation = "source-atop";
    }
    layerContext.globalAlpha = clamp01(alpha);

    if (rotation === 0) {
      layerContext.drawImage(
        temp,
        0,
        0,
        drawWidth,
        drawHeight,
        docX - drawWidth * 0.5,
        docY - drawHeight * 0.5,
        drawWidth,
        drawHeight,
      );
    } else {
      layerContext.translate(docX, docY);
      layerContext.rotate(rotation);
      layerContext.drawImage(
        temp,
        0,
        0,
        drawWidth,
        drawHeight,
        -drawWidth * 0.5,
        -drawHeight * 0.5,
        drawWidth,
        drawHeight,
      );
    }

    layerContext.restore();
    markLayerDirty(layer);
  }

  private sampleCarried(
    docX: number,
    docY: number,
    drawWidth: number,
    drawHeight: number,
    alpha: number,
  ): void {
    const carriedContext = this.carriedContext;
    if (
      !carriedContext ||
      !this.carriedCanvas ||
      this.carriedSize <= 0 ||
      drawWidth <= 0 ||
      drawHeight <= 0
    ) {
      return;
    }

    const sourceX = docX - drawWidth * 0.5;
    const sourceY = docY - drawHeight * 0.5;
    const sourceLeft = Math.max(0, Math.floor(sourceX));
    const sourceTop = Math.max(0, Math.floor(sourceY));
    const sourceRight = Math.min(
      this.document.width,
      Math.ceil(sourceX + drawWidth),
    );
    const sourceBottom = Math.min(
      this.document.height,
      Math.ceil(sourceY + drawHeight),
    );
    const sourceWidth = sourceRight - sourceLeft;
    const sourceHeight = sourceBottom - sourceTop;
    if (sourceWidth <= 0 || sourceHeight <= 0) return;

    const destLeft =
      ((sourceLeft - sourceX) / drawWidth) * this.carriedSize;
    const destTop =
      ((sourceTop - sourceY) / drawHeight) * this.carriedSize;
    const destWidth =
      (sourceWidth / drawWidth) * this.carriedSize;
    const destHeight =
      (sourceHeight / drawHeight) * this.carriedSize;

    carriedContext.globalCompositeOperation = "source-over";
    carriedContext.globalAlpha = clamp01(alpha);
    carriedContext.drawImage(
      this.document.activeLayer.canvas,
      sourceLeft,
      sourceTop,
      sourceWidth,
      sourceHeight,
      destLeft,
      destTop,
      destWidth,
      destHeight,
    );
    carriedContext.globalAlpha = 1;
  }

  private finishDirectStroke(): void {
    const layer = this.document.activeLayer;
    const layerContext = layer.canvas.getContext("2d");
    const rect = this.dirtyRect();
    const backupContext = this.layerBackupContext;

    markLayerDirty(layer);
    if (rect) {
      this.document.notifyPixelsChanged(
        layer.id,
        rect,
        this.document.strokeTiles,
        this.document.strokeTileCount,
      );
    }

    if (layerContext && backupContext && rect) {
      const before = backupContext.getImageData(
        rect.x,
        rect.y,
        rect.width,
        rect.height,
      );
      this.history.push(
        new StrokeEntry(this.document, layer.id, rect, before),
      );
    }

    this.lastStrokeRect = this.strokeRect();
    this.document.strokeActive = false;
    this.document.strokeGrained = false;
    this.document.strokeClipped = false;
    this.document.strokeOpacity = 1;
    this.document.strokeErases = false;
    this.document.clearStrokeDirty();
    this.grainActive = false;
    this.batchDirtyValid = false;
    this.carriedReady = false;
    this.directTool = null;
  }

  private tintedTip(mask: TipMask): OffscreenCanvas {
    const color = this.color;

    // Convert to a CSS color only when the bytes change, never per stamp.
    if (
      color.r !== this.tintColorR ||
      color.g !== this.tintColorG ||
      color.b !== this.tintColorB
    ) {
      this.tintColorR = color.r;
      this.tintColorG = color.g;
      this.tintColorB = color.b;
      this.tintColorCss = `rgb(${color.r}, ${color.g}, ${color.b})`;
    }

    if (
      this.tintCanvas &&
      this.tintCanvasMask === mask &&
      this.tintCanvasColor === this.tintColorCss
    ) {
      return this.tintCanvas;
    }

    const tinted = getTintedTip(mask, this.tintColorCss);
    this.tintCanvas = tinted;
    this.tintCanvasMask = mask;
    this.tintCanvasColor = this.tintColorCss;
    return tinted;
  }

  private ensureTip(): void {
    const tip = this.preset.tip;

    if (
      this.tipMask &&
      this.tipMaskKind === tip.kind &&
      this.tipMaskSize === this.size &&
      this.tipMaskHardness === tip.hardness &&
      this.tipMaskRoundness === tip.roundness &&
      this.tipMaskSeed === tip.seed
    ) {
      return;
    }

    this.tipMask = getTipMask(
      tip.kind,
      this.size,
      tip.hardness,
      tip.roundness,
      tip.seed,
    );
    this.tipMaskKind = tip.kind;
    this.tipMaskSize = this.size;
    this.tipMaskHardness = tip.hardness;
    this.tipMaskRoundness = tip.roundness;
    this.tipMaskSeed = tip.seed;
  }

  private prepareGrain(): void {
    this.grainActive = false;
    this.document.strokeGrained = false;

    const grain = this.preset.grain;
    if (!grain || !grain.enabled) return;

    const intensity = clamp01(grain.intensity);
    if (intensity <= 0) return;

    const pattern = this.getGrainPattern(grain.variant);
    if (!pattern) return;

    const scale = Math.max(0.05, grain.scale);
    let offsetX = 0;
    let offsetY = 0;

    if (grain.movement === "moving") {
      const offsetRange = GRAIN_TEXTURE_SIZE * scale;
      offsetX = this.random() * offsetRange;
      offsetY = this.random() * offsetRange;
    }

    pattern.setTransform({
      a: scale,
      b: 0,
      c: 0,
      d: scale,
      e: offsetX,
      f: offsetY,
    });

    this.grainIntensity = intensity;
    this.grainActive = true;
    this.document.strokeGrained = true;
  }

  private getGrainPattern(variant: GrainVariant): CanvasPattern | null {
    if (this.grainPattern && this.grainPatternVariant === variant) {
      return this.grainPattern;
    }

    const context = this.ensureGrainedContext();
    if (!context) return null;
    const pattern = context.createPattern(
      getGrainTexture(variant),
      "repeat",
    );
    this.grainPattern = pattern;
    this.grainPatternVariant = variant;
    return pattern;
  }

  private applyGrain(): Rect | null {
    const rect = this.batchRect();
    this.batchDirtyValid = false;
    if (!rect) return null;

    if (!this.grainActive) return rect;

    const pattern = this.grainPattern;
    if (!pattern) return rect;

    const context = this.ensureGrainedContext();
    if (!context) return rect;
    const { x, y, width, height } = rect;

    context.globalCompositeOperation = "source-over";
    context.globalAlpha = 1;
    context.clearRect(x, y, width, height);
    context.drawImage(
      this.document.strokeCanvas,
      x,
      y,
      width,
      height,
      x,
      y,
      width,
      height,
    );

    context.globalCompositeOperation = "destination-out";
    context.globalAlpha = this.grainIntensity;
    context.fillStyle = pattern;
    context.fillRect(x, y, width, height);

    context.globalCompositeOperation = "source-over";
    context.globalAlpha = 1;
    return rect;
  }

  private expandDirtyBounds(
    docX: number,
    docY: number,
    stampSize: number,
  ): void {
    const half = stampSize * 0.5 + 1;
    const minX = docX - half;
    const minY = docY - half;
    const maxX = docX + half;
    const maxY = docY + half;

    if (!this.dirtyValid) {
      this.dirtyMinDocX = minX;
      this.dirtyMinDocY = minY;
      this.dirtyMaxDocX = maxX;
      this.dirtyMaxDocY = maxY;
      this.dirtyValid = true;
      return;
    }

    if (minX < this.dirtyMinDocX) this.dirtyMinDocX = minX;
    if (minY < this.dirtyMinDocY) this.dirtyMinDocY = minY;
    if (maxX > this.dirtyMaxDocX) this.dirtyMaxDocX = maxX;
    if (maxY > this.dirtyMaxDocY) this.dirtyMaxDocY = maxY;
  }

  private expandBatchDirty(
    docX: number,
    docY: number,
    stampSize: number,
  ): void {
    const half = stampSize * 0.5 + 1;
    const minX = docX - half;
    const minY = docY - half;
    const maxX = docX + half;
    const maxY = docY + half;

    if (!this.batchDirtyValid) {
      this.batchDirtyMinDocX = minX;
      this.batchDirtyMinDocY = minY;
      this.batchDirtyMaxDocX = maxX;
      this.batchDirtyMaxDocY = maxY;
      this.batchDirtyValid = true;
      return;
    }

    if (minX < this.batchDirtyMinDocX) this.batchDirtyMinDocX = minX;
    if (minY < this.batchDirtyMinDocY) this.batchDirtyMinDocY = minY;
    if (maxX > this.batchDirtyMaxDocX) this.batchDirtyMaxDocX = maxX;
    if (maxY > this.batchDirtyMaxDocY) this.batchDirtyMaxDocY = maxY;
  }

  private batchRect(): Rect | null {
    if (!this.batchDirtyValid) return null;

    const x = Math.max(0, Math.floor(this.batchDirtyMinDocX));
    const y = Math.max(0, Math.floor(this.batchDirtyMinDocY));
    const right = Math.min(
      this.document.width,
      Math.ceil(this.batchDirtyMaxDocX),
    );
    const bottom = Math.min(
      this.document.height,
      Math.ceil(this.batchDirtyMaxDocY),
    );

    if (right <= x || bottom <= y) return null;

    const rect = this.batchRectScratch;
    rect.x = x;
    rect.y = y;
    rect.width = right - x;
    rect.height = bottom - y;
    return rect;
  }

  private strokeRect(): Rect | null {
    if (!this.dirtyValid) return null;

    const x = Math.max(0, Math.floor(this.dirtyMinDocX));
    const y = Math.max(0, Math.floor(this.dirtyMinDocY));
    const right = Math.min(this.document.width, Math.ceil(this.dirtyMaxDocX));
    const bottom = Math.min(
      this.document.height,
      Math.ceil(this.dirtyMaxDocY),
    );

    if (right <= x || bottom <= y) return null;

    const rect = this.strokeRectScratch;
    rect.x = x;
    rect.y = y;
    rect.width = right - x;
    rect.height = bottom - y;
    return rect;
  }

  private dirtyRect(): Rect | null {
    const stroke = this.strokeRect();
    if (!stroke) return null;

    const selection = this.document.selection;
    const bounds = selection.bounds;
    if (selection.isEmpty() || !bounds) return stroke;

    const x = Math.max(stroke.x, bounds.x);
    const y = Math.max(stroke.y, bounds.y);
    const right = Math.min(stroke.x + stroke.width, bounds.x + bounds.w);
    const bottom = Math.min(stroke.y + stroke.height, bounds.y + bounds.h);

    if (right <= x || bottom <= y) return null;

    const rect = this.dirtyRectScratch;
    rect.x = x;
    rect.y = y;
    rect.width = right - x;
    rect.height = bottom - y;
    return rect;
  }

  private effectiveSize(
    pressure: number,
    tiltX: number,
    tiltY: number,
  ): number {
    const baseSize = Math.max(1, this.size);
    const dynamics = this.preset.dynamics;
    const minSize = clamp01(dynamics.pressureToSize.min);
    const response =
      minSize +
      (1 - minSize) *
        curvePressure(
          dynamics.pressureToSize.curve,
          clamp01(pressure),
        );
    let size = baseSize * response;

    if (dynamics.tiltToSize !== 0) {
      const normalizedTiltX = clamp(tiltX / 90, -1, 1);
      const normalizedTiltY = clamp(tiltY / 90, -1, 1);
      const tilt = Math.min(
        1,
        Math.hypot(normalizedTiltX, normalizedTiltY),
      );
      size *= 1 + dynamics.tiltToSize * tilt;
    }

    if (dynamics.sizeJitter > 0) {
      size *= 1 - clamp01(dynamics.sizeJitter) * this.random();
    }

    return Math.max(MIN_STAMP_SIZE, size);
  }

  private effectiveFlow(pressure: number): number {
    const dynamics = this.preset.dynamics;
    const minOpacity = clamp01(dynamics.pressureToOpacity.min);
    const response =
      minOpacity +
      (1 - minOpacity) *
        curvePressure(
          dynamics.pressureToOpacity.curve,
          clamp01(pressure),
        );
    let flow = clamp01(this.preset.flow) * response;

    if (dynamics.opacityJitter > 0) {
      flow *= 1 - clamp01(dynamics.opacityJitter) * this.random();
    }

    return clamp01(flow);
  }

  private stampAngle(): number {
    const dynamics = this.preset.dynamics;
    let angle: number;

    if (dynamics.rotateMode === "follow") {
      angle = this.smoothedStrokeAngle();
    } else if (dynamics.rotateMode === "random") {
      angle = this.random() * Math.PI * 2;
    } else {
      angle = (this.preset.tip.angle * Math.PI) / 180;
    }

    if (dynamics.angleJitter > 0) {
      angle +=
        (this.random() * 2 - 1) *
        clamp01(dynamics.angleJitter) *
        Math.PI;
    }

    return angle;
  }

  private smoothedStrokeAngle(): number {
    if (!this.hasStrokeAngle) {
      this.strokeAngle = this.targetStrokeAngle;
      this.hasStrokeAngle = true;
      return this.strokeAngle;
    }

    let delta = this.targetStrokeAngle - this.strokeAngle;
    if (delta > Math.PI) {
      delta -= Math.PI * 2;
    } else if (delta < -Math.PI) {
      delta += Math.PI * 2;
    }

    this.strokeAngle += delta * FOLLOW_ANGLE_SMOOTHING;
    return this.strokeAngle;
  }

  private spacingDistance(): number {
    const fraction = Math.min(1, Math.max(0.01, this.preset.spacing));
    return Math.max(
      MIN_SPACING,
      Math.max(1, this.size) * fraction,
    );
  }
}

function curvePressure(curve: PressureCurve, pressure: number): number {
  switch (curve) {
    case "easeIn":
      return pressure * pressure;
    case "easeOut":
      return 1 - (1 - pressure) * (1 - pressure);
    case "easeInOut":
      return pressure * pressure * (3 - 2 * pressure);
    case "linear":
      return pressure;
  }
}

function blurFilter(radius: number): string {
  const pixels = Math.max(1, Math.round(radius));
  const cached = blurFilterCache[pixels];
  if (cached) return cached;

  const filter = `blur(${pixels}px)`;
  blurFilterCache[pixels] = filter;
  return filter;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}
