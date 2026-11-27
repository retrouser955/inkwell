import type { Document, Layer } from "./document";
import type { Viewport } from "./viewport";

export interface Renderer {
  resize(
    screenWidth: number,
    screenHeight: number,
    devicePixelRatio: number,
  ): void;
  markDirty(): void;
  destroy(): void;
}

const BACKGROUND_COLOR = "#2b2b2b";
const SHADOW_BLUR = 24;
const SHADOW_OFFSET_Y = 8;
const PIXELATED_ZOOM = 2;

export class Canvas2DRenderer implements Renderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly document: Document;
  private readonly viewport: Viewport;

  private scratchCanvas: OffscreenCanvas | null = null;
  private scratchContext: OffscreenCanvasRenderingContext2D | null = null;

  private screenWidth = 0;
  private screenHeight = 0;
  private devicePixelRatio = 1;
  private dirty = false;
  private frameId: number | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    document: Document,
    viewport: Viewport,
  ) {
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) {
      throw new Error("Canvas 2D context is not available.");
    }

    this.canvas = canvas;
    this.context = context;
    this.document = document;
    this.viewport = viewport;
  }

  resize(
    screenWidth: number,
    screenHeight: number,
    devicePixelRatio: number,
  ): void {
    const nextDpr = Math.max(1, devicePixelRatio || 1);
    const pixelWidth = Math.max(1, Math.round(screenWidth * nextDpr));
    const pixelHeight = Math.max(1, Math.round(screenHeight * nextDpr));

    if (
      this.screenWidth === screenWidth &&
      this.screenHeight === screenHeight &&
      this.devicePixelRatio === nextDpr &&
      this.canvas.width === pixelWidth &&
      this.canvas.height === pixelHeight
    ) {
      return;
    }

    this.screenWidth = screenWidth;
    this.screenHeight = screenHeight;
    this.devicePixelRatio = nextDpr;

    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;

    this.markDirty();
  }

  markDirty(): void {
    this.dirty = true;
    if (this.frameId === null) {
      this.frameId = requestAnimationFrame(this.frame);
    }
  }

  destroy(): void {
    if (this.frameId !== null) {
      cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }
  }

  private readonly frame = () => {
    this.frameId = null;
    if (!this.dirty) return;

    this.dirty = false;
    this.draw();
  };

  private draw(): void {
    if (this.screenWidth <= 0 || this.screenHeight <= 0) return;

    const context = this.context;
    const dpr = this.devicePixelRatio;

    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.fillStyle = BACKGROUND_COLOR;
    context.fillRect(0, 0, this.screenWidth, this.screenHeight);

    this.drawShadow(context);
    this.drawLayers(context);
  }

  private drawShadow(context: CanvasRenderingContext2D): void {
    const m = this.viewport.matrix;
    const width = this.document.width;
    const height = this.document.height;

    const x0 = m.e;
    const y0 = m.f;
    const x1 = m.a * width + m.e;
    const y1 = m.b * width + m.f;
    const x2 = m.c * height + m.e;
    const y2 = m.d * height + m.f;
    const x3 = m.a * width + m.c * height + m.e;
    const y3 = m.b * width + m.d * height + m.f;

    context.save();
    context.shadowColor = "rgba(0, 0, 0, 0.55)";
    context.shadowBlur = SHADOW_BLUR;
    context.shadowOffsetY = SHADOW_OFFSET_Y;
    context.beginPath();
    context.moveTo(x0, y0);
    context.lineTo(x1, y1);
    context.lineTo(x3, y3);
    context.lineTo(x2, y2);
    context.closePath();
    context.fillStyle = BACKGROUND_COLOR;
    context.fill();
    context.restore();
  }

  private drawLayers(context: CanvasRenderingContext2D): void {
    const m = this.viewport.matrix;
    const dpr = this.devicePixelRatio;

    context.setTransform(
      dpr * m.a,
      dpr * m.b,
      dpr * m.c,
      dpr * m.d,
      dpr * m.e,
      dpr * m.f,
    );
    context.imageSmoothingEnabled = this.viewport.zoom <= PIXELATED_ZOOM;
    context.imageSmoothingQuality = "low";

    for (const layer of this.document.layers) {
      if (!layer.visible) continue;

      const hasStroke =
        layer === this.document.activeLayer && this.document.strokeActive;

      if (hasStroke && this.document.strokeErases) {
        this.drawErasedLayer(context, layer);
        continue;
      }

      context.drawImage(layer.canvas, 0, 0);

      if (hasStroke) {
        context.globalAlpha = this.document.strokeOpacity;
        context.drawImage(
          this.document.strokeGrained
            ? this.document.grainedStrokeCanvas
            : this.document.strokeCanvas,
          0,
          0,
        );
        context.globalAlpha = 1;
      }
    }
  }

  private drawErasedLayer(
    context: CanvasRenderingContext2D,
    layer: Layer,
  ): void {
    this.ensureScratch();

    const scratchCanvas = this.scratchCanvas;
    const scratchContext = this.scratchContext;
    if (!scratchCanvas || !scratchContext) {
      context.drawImage(layer.canvas, 0, 0);
      return;
    }

    scratchContext.setTransform(1, 0, 0, 1, 0, 0);
    scratchContext.globalCompositeOperation = "source-over";
    scratchContext.globalAlpha = 1;
    scratchContext.clearRect(
      0,
      0,
      scratchCanvas.width,
      scratchCanvas.height,
    );
    scratchContext.drawImage(layer.canvas, 0, 0);

    scratchContext.globalCompositeOperation = "destination-out";
    scratchContext.globalAlpha = this.document.strokeOpacity;
    scratchContext.drawImage(
      this.document.strokeGrained
        ? this.document.grainedStrokeCanvas
        : this.document.strokeCanvas,
      0,
      0,
    );
    scratchContext.globalAlpha = 1;
    scratchContext.globalCompositeOperation = "source-over";

    context.drawImage(scratchCanvas, 0, 0);
  }

  private ensureScratch(): void {
    if (
      this.scratchCanvas &&
      this.scratchCanvas.width === this.document.width &&
      this.scratchCanvas.height === this.document.height
    ) {
      return;
    }

    this.scratchCanvas = new OffscreenCanvas(
      this.document.width,
      this.document.height,
    );
    this.scratchContext = this.scratchCanvas.getContext("2d");
  }
}
