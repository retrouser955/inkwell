import { GRAIN_TEXTURE_SIZE, getGrainTexture } from "./brushes/grain";
import { mulberry32 } from "./brushes/random";
import { getTipMask, getTintedTip, type TipMask } from "./brushes/tips";
import type {
  BrushPreset,
  GrainVariant,
  PressureCurve,
  TipKind,
} from "./brushes/types";
import type { Document, Layer } from "./document";
import { StrokeEntry } from "./history";
import type { History, Rect } from "./history";
import { markLayerDirty } from "./layer";

export type BrushMode = "brush" | "eraser";

const MIN_STAMP_SIZE = 0.5;
const MIN_SPACING = 0.5;
const FOLLOW_ANGLE_SMOOTHING = 0.2;
const DIRECT_TEMP_PADDING = 4;
const BLUR_STRENGTH_RATIO = 0.15;

const blurFilterCache: string[] = [];

export class BrushEngine {
  preset: BrushPreset;
  /** User size in document pixels. */
  size: number;
  /** User stroke opacity, applied once when the stroke is composited. */
  opacity: number;
  color = "#1a1a1a";
  mode: BrushMode = "brush";

  private readonly document: Document;
  private readonly history: History;
  private readonly onChange: () => void;
  private readonly onNotice: (message: string) => void;
  private readonly strokeContext: OffscreenCanvasRenderingContext2D;
  private readonly grainedContext: OffscreenCanvasRenderingContext2D;

  private tipMask: TipMask | null = null;
  private tipMaskKind: TipKind | null = null;
  private tipMaskSize = -1;
  private tipMaskHardness = -1;
  private tipMaskRoundness = -1;
  private tipMaskSeed = -1;
  private tintCanvas: OffscreenCanvas | null = null;
  private tintCanvasMask: TipMask | null = null;
  private tintCanvasColor = "";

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
  private smoothedDocX = 0;
  private smoothedDocY = 0;
  private previousDocX = 0;
  private previousDocY = 0;
  private previousPressure = 0;
  private previousTiltX = 0;
  private previousTiltY = 0;
  private lastRawDocX = 0;
  private lastRawDocY = 0;
  private lastRawPressure = 0;
  private lastRawTiltX = 0;
  private lastRawTiltY = 0;
  private hasRawPoint = false;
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

  constructor(
    document: Document,
    preset: BrushPreset,
    history: History,
    onChange: () => void,
    onNotice: (message: string) => void,
  ) {
    const strokeContext = document.strokeCanvas.getContext("2d");
    const grainedContext = document.grainedStrokeCanvas.getContext("2d");
    if (!strokeContext || !grainedContext) {
      throw new Error("Stroke canvas 2D context is not available.");
    }

    this.document = document;
    this.preset = preset;
    this.size = preset.size.default;
    this.opacity = preset.opacity.default;
    this.history = history;
    this.onChange = onChange;
    this.onNotice = onNotice;
    this.strokeContext = strokeContext;
    this.grainedContext = grainedContext;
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
    this.directTool =
      this.preset.blend === "smudge"
        ? "smudge"
        : this.preset.blend === "blur"
          ? "blur"
          : null;
    this.document.strokeActive = true;
    this.document.strokeOpacity = clamp01(this.opacity);
    this.document.strokeErases = this.strokeWillErase();
    this.strokeContext.clearRect(
      0,
      0,
      this.document.width,
      this.document.height,
    );
    this.grainedContext.clearRect(
      0,
      0,
      this.document.width,
      this.document.height,
    );

    this.random = mulberry32(this.strokeSeed);
    this.strokeSeed = (this.strokeSeed + 1) >>> 0;

    this.smoothedDocX = docX;
    this.smoothedDocY = docY;
    this.previousDocX = docX;
    this.previousDocY = docY;
    this.previousPressure = clamp01(pressure);
    this.previousTiltX = tiltX;
    this.previousTiltY = tiltY;
    this.lastRawDocX = docX;
    this.lastRawDocY = docY;
    this.lastRawPressure = this.previousPressure;
    this.lastRawTiltX = tiltX;
    this.lastRawTiltY = tiltY;
    this.hasRawPoint = false;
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

    this.stamp(docX, docY, this.previousPressure, tiltX, tiltY);
    this.distanceToNextStamp = this.spacingDoc;
    if (!this.directTool) this.applyGrain();
    this.onChange();
    return true;
  }

  private canPaintActiveLayer(): boolean {
    const layer = this.document.activeLayer;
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

  extend(
    docX: number,
    docY: number,
    pressure: number,
    tiltX: number,
    tiltY: number,
  ): void {
    if (!this.active) return;

    const clampedPressure = clamp01(pressure);
    this.lastRawDocX = docX;
    this.lastRawDocY = docY;
    this.lastRawPressure = clampedPressure;
    this.lastRawTiltX = tiltX;
    this.lastRawTiltY = tiltY;
    this.hasRawPoint = true;

    const smoothing = clamp(this.preset.smoothing, 0, 0.99);
    const smoothingAmount = 1 - smoothing;

    this.smoothedDocX += (docX - this.smoothedDocX) * smoothingAmount;
    this.smoothedDocY += (docY - this.smoothedDocY) * smoothingAmount;

    this.stampSegment(
      this.previousDocX,
      this.previousDocY,
      this.previousPressure,
      this.previousTiltX,
      this.previousTiltY,
      this.smoothedDocX,
      this.smoothedDocY,
      clampedPressure,
      tiltX,
      tiltY,
    );

    this.previousDocX = this.smoothedDocX;
    this.previousDocY = this.smoothedDocY;
    this.previousPressure = clampedPressure;
    this.previousTiltX = tiltX;
    this.previousTiltY = tiltY;
    this.document.strokeOpacity = clamp01(this.opacity);
    if (!this.directTool) this.applyGrain();

    this.onChange();
  }

  end(): void {
    if (!this.active) return;

    if (this.hasRawPoint) {
      const deltaX = this.lastRawDocX - this.previousDocX;
      const deltaY = this.lastRawDocY - this.previousDocY;
      if (deltaX * deltaX + deltaY * deltaY > 1e-6) {
        this.stampSegment(
          this.previousDocX,
          this.previousDocY,
          this.previousPressure,
          this.previousTiltX,
          this.previousTiltY,
          this.lastRawDocX,
          this.lastRawDocY,
          this.lastRawPressure,
          this.lastRawTiltX,
          this.lastRawTiltY,
        );
        this.previousDocX = this.lastRawDocX;
        this.previousDocY = this.lastRawDocY;
      }
    }

    if (this.directTool) {
      this.finishDirectStroke();
    } else {
      this.applyGrain();
      this.composite();
    }

    this.active = false;
    this.hasRawPoint = false;
    this.onChange();
  }

  private composite(): void {
    const layer = this.document.activeLayer;
    const layerContext = layer.canvas.getContext("2d");
    const rect = this.dirtyRect();
    const strokeCanvas = this.document.strokeGrained
      ? this.document.grainedStrokeCanvas
      : this.document.strokeCanvas;

    if (layerContext) {
      const before = rect
        ? layerContext.getImageData(
            rect.x,
            rect.y,
            rect.width,
            rect.height,
          )
        : null;

      layerContext.save();
      layerContext.globalAlpha = clamp01(this.document.strokeOpacity);
      layerContext.globalCompositeOperation = this.commitOperation(layer);
      layerContext.drawImage(strokeCanvas, 0, 0);
      layerContext.restore();
      markLayerDirty(layer);

      if (rect && before) {
        const after = layerContext.getImageData(
          rect.x,
          rect.y,
          rect.width,
          rect.height,
        );
        this.history.push(
          new StrokeEntry(this.document, layer.id, rect, before, after),
        );
      }
    }

    this.strokeContext.clearRect(
      0,
      0,
      this.document.width,
      this.document.height,
    );
    this.grainedContext.clearRect(
      0,
      0,
      this.document.width,
      this.document.height,
    );
    this.document.strokeActive = false;
    this.document.strokeGrained = false;
    this.document.strokeOpacity = 1;
    this.document.strokeErases = false;
    this.grainActive = false;
    this.batchDirtyValid = false;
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
      context.save();
      context.translate(stampDocX, stampDocY);
      context.rotate(rotation);
      context.drawImage(
        tint,
        -drawWidth * 0.5,
        -drawHeight * 0.5,
        drawWidth,
        drawHeight,
      );
      context.restore();
    }
    context.globalAlpha = 1;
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
    const layerContext = this.document.activeLayer.canvas.getContext("2d");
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
    const layerContext = this.document.activeLayer.canvas.getContext("2d");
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

    if (layerContext && backupContext && rect) {
      const before = backupContext.getImageData(
        rect.x,
        rect.y,
        rect.width,
        rect.height,
      );
      const after = layerContext.getImageData(
        rect.x,
        rect.y,
        rect.width,
        rect.height,
      );
      this.history.push(
        new StrokeEntry(this.document, layer.id, rect, before, after),
      );
    }

    this.strokeContext.clearRect(
      0,
      0,
      this.document.width,
      this.document.height,
    );
    this.grainedContext.clearRect(
      0,
      0,
      this.document.width,
      this.document.height,
    );
    this.document.strokeActive = false;
    this.document.strokeGrained = false;
    this.document.strokeOpacity = 1;
    this.document.strokeErases = false;
    this.grainActive = false;
    this.batchDirtyValid = false;
    this.carriedReady = false;
    this.directTool = null;
  }

  private tintedTip(mask: TipMask): OffscreenCanvas {
    if (
      this.tintCanvas &&
      this.tintCanvasMask === mask &&
      this.tintCanvasColor === this.color
    ) {
      return this.tintCanvas;
    }

    const tinted = getTintedTip(mask, this.color);
    this.tintCanvas = tinted;
    this.tintCanvasMask = mask;
    this.tintCanvasColor = this.color;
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

    const pattern = this.grainedContext.createPattern(
      getGrainTexture(variant),
      "repeat",
    );
    this.grainPattern = pattern;
    this.grainPatternVariant = variant;
    return pattern;
  }

  private applyGrain(): void {
    if (!this.grainActive) {
      this.batchDirtyValid = false;
      return;
    }

    if (!this.batchDirtyValid) return;
    this.batchDirtyValid = false;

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
    if (right <= x || bottom <= y) return;

    const pattern = this.grainPattern;
    if (!pattern) return;

    const context = this.grainedContext;
    const width = right - x;
    const height = bottom - y;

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

  private dirtyRect(): Rect | null {
    if (!this.dirtyValid) return null;

    const x = Math.max(0, Math.floor(this.dirtyMinDocX));
    const y = Math.max(0, Math.floor(this.dirtyMinDocY));
    const right = Math.min(
      this.document.width,
      Math.ceil(this.dirtyMaxDocX),
    );
    const bottom = Math.min(
      this.document.height,
      Math.ceil(this.dirtyMaxDocY),
    );

    if (right <= x || bottom <= y) return null;

    return {
      x,
      y,
      width: right - x,
      height: bottom - y,
    };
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
