import type { BrushPreset, PressureCurve } from "./brushes/types";
import type { Document } from "./document";
import type { History, Rect } from "./history";

export type BrushMode = "brush" | "eraser";

const TIP_PADDING = 2;
const MIN_STAMP_SIZE = 0.5;
const MIN_SPACING = 0.5;
const FOLLOW_ANGLE_SMOOTHING = 0.2;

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
  private readonly strokeContext: OffscreenCanvasRenderingContext2D;

  private tipCanvas: OffscreenCanvas | null = null;
  private tintCanvas: OffscreenCanvas | null = null;
  private tintContext: OffscreenCanvasRenderingContext2D | null = null;
  private tipBaseSize = 0;
  private tipHardness = -1;
  private tintColor: string | null = null;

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

  constructor(
    document: Document,
    preset: BrushPreset,
    history: History,
    onChange: () => void,
  ) {
    const strokeContext = document.strokeCanvas.getContext("2d");
    if (!strokeContext) {
      throw new Error("Stroke canvas 2D context is not available.");
    }

    this.document = document;
    this.preset = preset;
    this.size = preset.size.default;
    this.opacity = preset.opacity.default;
    this.history = history;
    this.onChange = onChange;
    this.strokeContext = strokeContext;
  }

  begin(
    docX: number,
    docY: number,
    pressure: number,
    tiltX: number,
    tiltY: number,
  ): void {
    if (this.active) this.end();

    this.active = true;
    this.document.strokeActive = true;
    this.document.strokeOpacity = clamp01(this.opacity);
    this.document.strokeErases =
      this.mode === "eraser" || this.preset.blend === "erase";
    this.strokeContext.clearRect(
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

    this.stamp(docX, docY, this.previousPressure, tiltX, tiltY);
    this.distanceToNextStamp = this.spacingDoc;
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

    this.composite();

    this.active = false;
    this.hasRawPoint = false;
    this.onChange();
  }

  private composite(): void {
    const layer = this.document.activeLayer;
    const layerContext = layer.canvas.getContext("2d");
    const rect = this.dirtyRect();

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
      layerContext.globalCompositeOperation = this.document.strokeErases
        ? "destination-out"
        : this.preset.blend === "multiply"
          ? "multiply"
          : "source-over";
      layerContext.drawImage(this.document.strokeCanvas, 0, 0);
      layerContext.restore();

      if (rect && before) {
        const after = layerContext.getImageData(
          rect.x,
          rect.y,
          rect.width,
          rect.height,
        );
        this.history.push({
          layerId: layer.id,
          rect,
          before,
          after,
        });
      }
    }

    this.strokeContext.clearRect(
      0,
      0,
      this.document.width,
      this.document.height,
    );
    this.document.strokeActive = false;
    this.document.strokeOpacity = 1;
    this.document.strokeErases = false;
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

    const tip = this.tipCanvas;
    const tint = this.tintCanvas;
    const tintContext = this.tintContext;
    if (!tip || !tint || !tintContext || this.tipBaseSize <= 0) return;

    this.tintTip(tip, tint, tintContext);

    const dynamics = this.preset.dynamics;
    const effectiveSize = this.effectiveSize(pressure, tiltX, tiltY);
    const rotation = this.stampAngle();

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

    const scale = effectiveSize / this.tipBaseSize;
    const drawSize = tint.width * scale;
    const context = this.strokeContext;

    context.globalAlpha = this.effectiveFlow(pressure);
    if (rotation === 0) {
      context.drawImage(
        tint,
        stampDocX - drawSize * 0.5,
        stampDocY - drawSize * 0.5,
        drawSize,
        drawSize,
      );
    } else {
      context.save();
      context.translate(stampDocX, stampDocY);
      context.rotate(rotation);
      context.drawImage(
        tint,
        -drawSize * 0.5,
        -drawSize * 0.5,
        drawSize,
        drawSize,
      );
      context.restore();
    }
    context.globalAlpha = 1;
  }

  private tintTip(
    tip: OffscreenCanvas,
    tint: OffscreenCanvas,
    tintContext: OffscreenCanvasRenderingContext2D,
  ): void {
    if (this.tintColor === this.color) return;

    tintContext.globalCompositeOperation = "source-over";
    tintContext.clearRect(0, 0, tint.width, tint.height);
    tintContext.drawImage(tip, 0, 0);
    tintContext.globalCompositeOperation = "source-in";
    tintContext.fillStyle = this.color;
    tintContext.fillRect(0, 0, tint.width, tint.height);
    tintContext.globalCompositeOperation = "source-over";
    this.tintColor = this.color;
  }

  private ensureTip(): void {
    const size = Math.max(1, this.size);
    const hardness = clamp01(this.preset.tip.hardness);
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
    this.tintColor = null;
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

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}
