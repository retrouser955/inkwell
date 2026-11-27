import type { Document } from "./document";

export interface BrushSettings {
  size: number;
  opacity: number;
  flow: number;
  hardness: number;
  spacing: number;
  pressureToSize: number;
  pressureToOpacity: number;
  smoothing: number;
}

export const DEFAULT_BRUSH_SETTINGS: BrushSettings = {
  size: 64,
  opacity: 1,
  flow: 1,
  hardness: 0.8,
  spacing: 0.1,
  pressureToSize: 0.8,
  pressureToOpacity: 0.5,
  smoothing: 0.4,
};

const TIP_PADDING = 2;
const MIN_STAMP_SIZE = 0.5;
const MIN_SPACING = 0.5;

export class BrushEngine {
  readonly settings: BrushSettings;
  color = "#1a1a1a";

  private readonly document: Document;
  private readonly onChange: () => void;
  private readonly strokeContext: OffscreenCanvasRenderingContext2D;

  private tipCanvas: OffscreenCanvas | null = null;
  private tintCanvas: OffscreenCanvas | null = null;
  private tintContext: OffscreenCanvasRenderingContext2D | null = null;
  private tipBaseSize = 0;
  private tipHardness = -1;

  private active = false;
  private smoothedDocX = 0;
  private smoothedDocY = 0;
  private previousDocX = 0;
  private previousDocY = 0;
  private previousPressure = 0;
  private lastRawDocX = 0;
  private lastRawDocY = 0;
  private lastRawPressure = 0;
  private hasRawPoint = false;
  private distanceToNextStamp = 0;
  private spacingDoc = 0;

  constructor(
    document: Document,
    settings: BrushSettings,
    onChange: () => void,
  ) {
    const strokeContext = document.strokeCanvas.getContext("2d");
    if (!strokeContext) {
      throw new Error("Stroke canvas 2D context is not available.");
    }

    this.document = document;
    this.settings = settings;
    this.onChange = onChange;
    this.strokeContext = strokeContext;
  }

  begin(docX: number, docY: number, pressure: number): void {
    if (this.active) this.end();

    this.active = true;
    this.document.strokeActive = true;
    this.document.strokeOpacity = clamp01(this.settings.opacity);
    this.strokeContext.clearRect(
      0,
      0,
      this.document.width,
      this.document.height,
    );

    this.smoothedDocX = docX;
    this.smoothedDocY = docY;
    this.previousDocX = docX;
    this.previousDocY = docY;
    this.previousPressure = clamp01(pressure);
    this.lastRawDocX = docX;
    this.lastRawDocY = docY;
    this.lastRawPressure = this.previousPressure;
    this.hasRawPoint = false;
    this.distanceToNextStamp = 0;
    this.spacingDoc = this.spacingDistance();

    this.stamp(docX, docY, this.previousPressure);
    this.distanceToNextStamp = this.spacingDoc;
    this.onChange();
  }

  extend(docX: number, docY: number, pressure: number): void {
    if (!this.active) return;

    const clampedPressure = clamp01(pressure);
    this.lastRawDocX = docX;
    this.lastRawDocY = docY;
    this.lastRawPressure = clampedPressure;
    this.hasRawPoint = true;

    const smoothing = Math.min(0.99, Math.max(0, this.settings.smoothing));
    const smoothingAmount = 1 - smoothing;

    this.smoothedDocX += (docX - this.smoothedDocX) * smoothingAmount;
    this.smoothedDocY += (docY - this.smoothedDocY) * smoothingAmount;

    this.stampSegment(
      this.previousDocX,
      this.previousDocY,
      this.previousPressure,
      this.smoothedDocX,
      this.smoothedDocY,
      clampedPressure,
    );

    this.previousDocX = this.smoothedDocX;
    this.previousDocY = this.smoothedDocY;
    this.previousPressure = clampedPressure;
    this.document.strokeOpacity = clamp01(this.settings.opacity);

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
          this.lastRawDocX,
          this.lastRawDocY,
          this.lastRawPressure,
        );
        this.previousDocX = this.lastRawDocX;
        this.previousDocY = this.lastRawDocY;
      }
    }

    this.composite();

    this.active = false;
    this.hasRawPoint = false;
    this.onChange();
  }

  private composite(): void {
    const layerContext = this.document.activeLayer.canvas.getContext("2d");
    if (layerContext) {
      layerContext.save();
      layerContext.globalAlpha = clamp01(this.document.strokeOpacity);
      layerContext.drawImage(this.document.strokeCanvas, 0, 0);
      layerContext.restore();
    }

    this.strokeContext.clearRect(
      0,
      0,
      this.document.width,
      this.document.height,
    );
    this.document.strokeActive = false;
    this.document.strokeOpacity = 1;
  }

  private stampSegment(
    fromDocX: number,
    fromDocY: number,
    fromPressure: number,
    toDocX: number,
    toDocY: number,
    toPressure: number,
  ): void {
    const deltaX = toDocX - fromDocX;
    const deltaY = toDocY - fromDocY;
    const lengthSquared = deltaX * deltaX + deltaY * deltaY;
    if (lengthSquared < 1e-12) return;

    const length = Math.sqrt(lengthSquared);
    let travelled = 0;

    while (this.distanceToNextStamp <= length - travelled) {
      const t = (travelled + this.distanceToNextStamp) / length;
      const pressure =
        fromPressure + (toPressure - fromPressure) * t;
      this.stamp(
        fromDocX + deltaX * t,
        fromDocY + deltaY * t,
        pressure,
      );

      travelled += this.distanceToNextStamp;
      this.distanceToNextStamp = this.spacingDoc;
    }

    this.distanceToNextStamp -= length - travelled;
    if (this.distanceToNextStamp < 0) this.distanceToNextStamp = 0;
  }

  private stamp(docX: number, docY: number, pressure: number): void {
    this.ensureTip();

    const tip = this.tipCanvas;
    const tint = this.tintCanvas;
    const tintContext = this.tintContext;
    if (!tip || !tint || !tintContext || this.tipBaseSize <= 0) return;

    tintContext.globalCompositeOperation = "source-over";
    tintContext.clearRect(0, 0, tint.width, tint.height);
    tintContext.drawImage(tip, 0, 0);
    tintContext.globalCompositeOperation = "source-in";
    tintContext.fillStyle = this.color;
    tintContext.fillRect(0, 0, tint.width, tint.height);
    tintContext.globalCompositeOperation = "source-over";

    const effectiveSize = this.effectiveSize(pressure);
    const scale = effectiveSize / this.tipBaseSize;
    const drawSize = tint.width * scale;
    const context = this.strokeContext;

    context.globalAlpha = this.effectiveFlow(pressure);
    context.drawImage(
      tint,
      docX - drawSize * 0.5,
      docY - drawSize * 0.5,
      drawSize,
      drawSize,
    );
    context.globalAlpha = 1;
  }

  private ensureTip(): void {
    const size = Math.max(1, this.settings.size);
    const hardness = clamp01(this.settings.hardness);
    if (
      this.tipCanvas &&
      this.tipBaseSize === size &&
      this.tipHardness === hardness
    ) {
      return;
    }

    const diameter = Math.max(1, Math.ceil(size));
    const dimension = diameter + TIP_PADDING * 2;
    const canvas = new OffscreenCanvas(dimension, dimension);
    const context = canvas.getContext("2d");
    if (!context) return;

    const center = dimension * 0.5;
    const radius = diameter * 0.5;

    if (hardness >= 0.995) {
      context.fillStyle = "#ffffff";
      context.beginPath();
      context.arc(center, center, Math.max(0.5, radius - 0.5), 0, Math.PI * 2);
      context.fill();
    } else {
      const gradient = context.createRadialGradient(
        center,
        center,
        0,
        center,
        center,
        radius,
      );
      gradient.addColorStop(0, "rgba(255, 255, 255, 1)");
      gradient.addColorStop(
        Math.max(0.001, Math.min(0.999, hardness)),
        "rgba(255, 255, 255, 1)",
      );
      gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
      context.fillStyle = gradient;
      context.fillRect(0, 0, dimension, dimension);
    }

    this.tipCanvas = canvas;
    this.tipBaseSize = size;
    this.tipHardness = hardness;

    this.tintCanvas = new OffscreenCanvas(dimension, dimension);
    this.tintContext = this.tintCanvas.getContext("2d");
  }

  private effectiveSize(pressure: number): number {
    const baseSize = Math.max(1, this.settings.size);
    const amount = clamp01(this.settings.pressureToSize);
    return Math.max(
      MIN_STAMP_SIZE,
      baseSize * (1 - amount + amount * clamp01(pressure)),
    );
  }

  private effectiveFlow(pressure: number): number {
    const amount = clamp01(this.settings.pressureToOpacity);
    return (
      clamp01(this.settings.flow) *
      (1 - amount + amount * clamp01(pressure))
    );
  }

  private spacingDistance(): number {
    const fraction = Math.min(1, Math.max(0.01, this.settings.spacing));
    return Math.max(
      MIN_SPACING,
      Math.max(1, this.settings.size) * fraction,
    );
  }
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}
