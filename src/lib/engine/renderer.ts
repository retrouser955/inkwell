import type { Document, Layer } from "./document";
import { BLEND_MODES, blendToCompositeOperation } from "./layer";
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

const FNV_OFFSET_BASIS = 2166136261 | 0;
const FNV_PRIME = 16777619;

/** Document-sized scratch canvases shared by every composite pass. */
export interface CompositeBuffers {
  group: OffscreenCanvas;
  groupContext: OffscreenCanvasRenderingContext2D;
  clip: OffscreenCanvas;
  clipContext: OffscreenCanvasRenderingContext2D;
  layer: OffscreenCanvas;
  layerContext: OffscreenCanvasRenderingContext2D;
}

export function createCompositeBuffers(
  width: number,
  height: number,
): CompositeBuffers | null {
  const group = new OffscreenCanvas(width, height);
  const groupContext = group.getContext("2d");
  const clip = new OffscreenCanvas(width, height);
  const clipContext = clip.getContext("2d");
  const layer = new OffscreenCanvas(width, height);
  const layerContext = layer.getContext("2d");

  if (!groupContext || !clipContext || !layerContext) return null;

  return { group, groupContext, clip, clipContext, layer, layerContext };
}

/**
 * Flattens the layer stack bottom-to-top into `target`. Shared by the on-screen
 * renderer and project thumbnails, so both use identical blending and clipping.
 */
export function compositeDocument(
  document: Document,
  target: OffscreenCanvasRenderingContext2D,
  buffers: CompositeBuffers,
  background: string | null = null,
): void {
  clearCanvas(document, target);

  if (background !== null) {
    target.fillStyle = background;
    target.fillRect(0, 0, document.width, document.height);
  }

  // A group is one non-clipped base plus the clipped layers right above it.
  const layers = document.layers;
  let index = 0;
  while (index < layers.length) {
    let end = index + 1;
    while (end < layers.length && layers[end].clipped) end++;

    drawGroup(document, layers[index], index + 1, end, target, buffers);
    index = end;
  }
}

function drawGroup(
  document: Document,
  base: Layer,
  firstClipped: number,
  end: number,
  target: OffscreenCanvasRenderingContext2D,
  buffers: CompositeBuffers,
): void {
  if (!base.visible) return;

  const baseHasStroke = hasStroke(document, base);

  if (firstClipped >= end) {
    if (!baseHasStroke) {
      drawContent(target, base.canvas, base.opacity, base.blend);
      return;
    }

    // A solo layer with an in-progress stroke is combined on a temp copy so
    // the stroke inherits the layer's opacity and blend mode once.
    const layerContext = buffers.layerContext;
    clearCanvas(document, layerContext);
    layerContext.drawImage(base.canvas, 0, 0);
    drawActiveStroke(document, layerContext, base);
    drawContent(target, buffers.layer, base.opacity, base.blend);
    return;
  }

  const groupContext = buffers.groupContext;
  clearCanvas(document, groupContext);
  groupContext.drawImage(base.canvas, 0, 0);
  if (baseHasStroke) drawActiveStroke(document, groupContext, base);

  const layers = document.layers;
  for (let i = firstClipped; i < end; i++) {
    const layer = layers[i];
    if (!layer.visible) continue;

    const clipContext = buffers.clipContext;
    clearCanvas(document, clipContext);
    clipContext.drawImage(layer.canvas, 0, 0);

    if (hasStroke(document, layer)) {
      drawActiveStroke(document, clipContext, layer);
    }

    // While erasing the base, erase the clipped layers too so the preview
    // matches the base alpha they are clipped to.
    if (baseHasStroke && document.strokeErases) {
      drawStrokePixels(document, clipContext, "destination-out");
    }

    clipContext.globalCompositeOperation = "destination-in";
    clipContext.drawImage(base.canvas, 0, 0);
    clipContext.globalCompositeOperation = "source-over";

    drawContent(groupContext, buffers.clip, layer.opacity, layer.blend);
  }

  drawContent(target, buffers.group, base.opacity, base.blend);
}

function drawContent(
  target: OffscreenCanvasRenderingContext2D,
  content: CanvasImageSource,
  opacity: number,
  blend: Layer["blend"],
): void {
  target.globalAlpha = clamp01(opacity);
  target.globalCompositeOperation = blendToCompositeOperation(blend);
  target.drawImage(content, 0, 0);
  target.globalAlpha = 1;
  target.globalCompositeOperation = "source-over";
}

function drawActiveStroke(
  document: Document,
  target: OffscreenCanvasRenderingContext2D,
  layer: Layer,
): void {
  drawStrokePixels(
    document,
    target,
    document.strokeErases
      ? "destination-out"
      : layer.alphaLock
        ? "source-atop"
        : "source-over",
  );
}

function drawStrokePixels(
  document: Document,
  target: OffscreenCanvasRenderingContext2D,
  operation: GlobalCompositeOperation,
): void {
  target.globalAlpha = clamp01(document.strokeOpacity);
  target.globalCompositeOperation = operation;
  target.drawImage(
    document.strokeGrained
      ? document.grainedStrokeCanvas
      : document.strokeCanvas,
    0,
    0,
  );
  target.globalAlpha = 1;
  target.globalCompositeOperation = "source-over";
}

function hasStroke(document: Document, layer: Layer): boolean {
  return (
    document.strokeActive &&
    layer.visible &&
    layer.id === document.activeLayerId
  );
}

function clearCanvas(
  document: Document,
  context: OffscreenCanvasRenderingContext2D,
): void {
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.globalCompositeOperation = "source-over";
  context.clearRect(0, 0, document.width, document.height);
}

/**
 * Composites the layer stack into a reused document-sized canvas, then draws
 * that canvas through the viewport matrix. The composite is rebuilt only when
 * layer pixels or properties change, so pan, zoom, and rotation just redraw the
 * cached result.
 */
export class Canvas2DRenderer implements Renderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly document: Document;
  private readonly viewport: Viewport;

  private documentCanvas: OffscreenCanvas | null = null;
  private documentContext: OffscreenCanvasRenderingContext2D | null = null;
  private buffers: CompositeBuffers | null = null;

  private compositeSignature = 0;
  private compositeValid = false;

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

    this.documentCanvas = null;
    this.documentContext = null;
    this.buffers = null;
    this.compositeValid = false;
  }

  private readonly frame = () => {
    this.frameId = null;
    if (!this.dirty) return;

    this.dirty = false;
    this.draw();
  };

  private draw(): void {
    if (this.screenWidth <= 0 || this.screenHeight <= 0) return;
    if (!this.ensureBuffers()) return;

    this.compositeIfNeeded();

    const context = this.context;
    const dpr = this.devicePixelRatio;

    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.fillStyle = BACKGROUND_COLOR;
    context.fillRect(0, 0, this.screenWidth, this.screenHeight);

    this.drawShadow(context);

    const composite = this.documentCanvas;
    if (!composite) return;

    const m = this.viewport.matrix;
    context.setTransform(
      dpr * m.a,
      dpr * m.b,
      dpr * m.c,
      dpr * m.d,
      dpr * m.e,
      dpr * m.f,
    );
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.imageSmoothingEnabled = this.viewport.zoom <= PIXELATED_ZOOM;
    context.imageSmoothingQuality = "low";
    context.drawImage(composite, 0, 0);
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

  private ensureBuffers(): boolean {
    const width = this.document.width;
    const height = this.document.height;

    if (
      this.documentCanvas &&
      this.documentCanvas.width === width &&
      this.documentCanvas.height === height &&
      this.documentContext
    ) {
      return true;
    }

    this.documentCanvas = new OffscreenCanvas(width, height);
    this.documentContext = this.documentCanvas.getContext("2d");
    this.buffers = createCompositeBuffers(width, height);
    this.compositeValid = false;

    return this.documentContext !== null && this.buffers !== null;
  }

  /**
   * Rebuilds the document composite only when layer pixels, properties, order,
   * or the active stroke target changed. Panning and zooming reuse the cache.
   */
  private compositeIfNeeded(): void {
    const signature = this.layerSignature();
    if (
      this.compositeValid &&
      !this.document.strokeActive &&
      signature === this.compositeSignature
    ) {
      return;
    }

    this.compositeSignature = signature;
    this.compositeValid = true;
    this.composite();
  }

  private composite(): void {
    const target = this.documentContext;
    const buffers = this.buffers;
    if (!target || !buffers) return;

    compositeDocument(this.document, target, buffers);
  }

  private layerSignature(): number {
    let hash = FNV_OFFSET_BASIS;
    const layers = this.document.layers;

    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      hash = hashString(hash, layer.id);
      hash = hashNumber(hash, layer.visible ? 1 : 0);
      hash = hashNumber(hash, layer.clipped ? 1 : 0);
      hash = hashNumber(hash, layer.dirtyVersion);
      hash = hashNumber(hash, Math.round(layer.opacity * 1000));
      hash = hashNumber(hash, BLEND_MODES.indexOf(layer.blend));
    }

    return hashString(hash, this.document.activeLayerId);
  }
}

function hashNumber(hash: number, value: number): number {
  return Math.imul(hash ^ value, FNV_PRIME);
}

function hashString(hash: number, value: string): number {
  let result = hash;
  for (let i = 0; i < value.length; i++) {
    result = Math.imul(result ^ value.charCodeAt(i), FNV_PRIME);
  }
  return result;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}
