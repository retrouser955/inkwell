import type { Document, Layer } from "./document";
import type { Rect } from "./history";
import { BLEND_MODES, blendToCompositeOperation } from "./layer";
import { perf } from "./perf";
import type { Viewport } from "./viewport";

/**
 * Optional GPU live-stroke preview provided by a renderer. The brush engine
 * feeds packed stamp parameters during a stroke and commits the accumulated
 * pixels back into the CPU stroke buffer on pointer-up.
 */
export interface StrokePreviewSink {
  begin(): void;
  addStamp(
    tipCanvas: OffscreenCanvas,
    tipKey: string,
    tipSize: number,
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
  ): void;
  /** Copies the GPU stroke inside `rect` into `targetCanvas`'s 2D context. */
  finishInto(rect: Rect, targetCanvas: OffscreenCanvas): boolean;
  cancel(): void;
}

export interface Renderer {
  readonly backend: "canvas2d" | "webgl2";
  resize(
    screenWidth: number,
    screenHeight: number,
    devicePixelRatio: number,
  ): void;
  markDirty(): void;
  /** Flattened document composite, recomposited if it is stale. */
  getCompositeCanvas(): OffscreenCanvas | null;
  /**
   * Optional direct readback for renderers whose composite lives on the GPU.
   * Returns straight-alpha pixels in a `width x height` ImageData; pixels
   * outside the document are transparent.
   */
  readCompositeRegion?(
    docX: number,
    docY: number,
    width: number,
    height: number,
  ): ImageData | null;
  /** Optional GPU live-stroke stamp sink; Canvas2D renderers omit it. */
  createStrokeSink?(): StrokePreviewSink | null;
  destroy(): void;
}

const BACKGROUND_COLOR = "#2b2b2b";
const SHADOW_BLUR = 24;
const SHADOW_OFFSET_Y = 8;
export const PIXELATED_ZOOM = 2;
const ANTS_DASH_LENGTH = 4;
const ANTS_TICK_MS = 100;
const ANTS_OFFSET_CYCLE = 8;
const ANTS_CULL_PADDING = 8;

export interface AntsLoop {
  points: Float32Array;
  minDocX: number;
  minDocY: number;
  maxDocX: number;
  maxDocY: number;
}

const FNV_OFFSET_BASIS = 2166136261 | 0;
const FNV_PRIME = 16777619;

/** One lazily allocated document-sized scratch canvas and its context. */
export interface ScratchCanvas {
  canvas: OffscreenCanvas;
  context: OffscreenCanvasRenderingContext2D;
}

/** Document-sized scratch canvases allocated only when a composite path needs them. */
export interface CompositeBuffers {
  getGroup(): ScratchCanvas | null;
  getClip(): ScratchCanvas | null;
  getLayer(): ScratchCanvas | null;
  dispose(): void;
}

export function createCompositeBuffers(
  width: number,
  height: number,
): CompositeBuffers | null {
  return new CompositeBufferSet(width, height);
}

class CompositeBufferSet implements CompositeBuffers {
  private group: ScratchCanvas | null = null;
  private clip: ScratchCanvas | null = null;
  private layer: ScratchCanvas | null = null;

  constructor(
    private readonly width: number,
    private readonly height: number,
  ) {}

  getGroup(): ScratchCanvas | null {
    if (!this.group) this.group = this.create();
    return this.group;
  }

  getClip(): ScratchCanvas | null {
    if (!this.clip) this.clip = this.create();
    return this.clip;
  }

  getLayer(): ScratchCanvas | null {
    if (!this.layer) this.layer = this.create();
    return this.layer;
  }

  dispose(): void {
    this.shrink(this.group);
    this.shrink(this.clip);
    this.shrink(this.layer);
    this.group = null;
    this.clip = null;
    this.layer = null;
  }

  private create(): ScratchCanvas | null {
    const canvas = new OffscreenCanvas(this.width, this.height);
    const context = canvas.getContext("2d");
    if (!context) return null;
    return { canvas, context };
  }

  private shrink(scratch: ScratchCanvas | null): void {
    if (!scratch) return;
    scratch.canvas.width = 1;
    scratch.canvas.height = 1;
  }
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
  clearArea(document, target, null);

  if (background !== null) {
    target.fillStyle = background;
    target.fillRect(0, 0, document.width, document.height);
  }

  drawLayerStack(document, target, buffers, null);
}

/**
 * Recomposites only one document rectangle into `target`, leaving the rest of
 * the cached composite untouched. Used for live stroke previews so frame cost
 * scales with the dirty area instead of the whole document.
 */
export function compositeDocumentRegion(
  document: Document,
  target: OffscreenCanvasRenderingContext2D,
  buffers: CompositeBuffers,
  area: Rect,
): void {
  target.save();
  target.setTransform(1, 0, 0, 1, 0, 0);
  target.globalAlpha = 1;
  target.globalCompositeOperation = "source-over";
  target.clearRect(area.x, area.y, area.width, area.height);
  target.beginPath();
  target.rect(area.x, area.y, area.width, area.height);
  target.clip();
  drawLayerStack(document, target, buffers, area);
  target.restore();
}

function drawLayerStack(
  document: Document,
  target: OffscreenCanvasRenderingContext2D,
  buffers: CompositeBuffers,
  area: Rect | null,
): void {
  // A group is one non-clipped base plus the clipped layers right above it.
  const layers = document.layers;
  let index = 0;
  while (index < layers.length) {
    let end = index + 1;
    while (end < layers.length && layers[end].clipped) end++;

    drawGroup(document, layers[index], index + 1, end, target, buffers, area);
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
  area: Rect | null,
): void {
  if (!base.visible) return;

  const baseHasStroke = hasStroke(document, base);
  const floating = document.floatingSelection;
  const baseHasFloating = floating !== null && floating.layerId === base.id;

  if (firstClipped >= end) {
    if (!baseHasStroke && !baseHasFloating) {
      drawContent(target, base.canvas, base.opacity, base.blend, area);
      return;
    }

    // With normal blending and full opacity the cleared target *is* the temp
    // copy: draw the layer and its live stroke/floating pixels straight into
    // it. This skips a document-sized scratch canvas (significant under
    // WebKit's canvas memory cap) and one cross-canvas blit per stroke frame.
    if (base.blend === "normal" && base.opacity >= 1) {
      drawContent(target, base.canvas, 1, "normal", area);
      if (baseHasStroke) drawActiveStroke(document, target, base, area);
      if (baseHasFloating) drawFloating(floating, target, area);
      return;
    }

    // Otherwise combine the solo layer on a temp copy so opacity and blend
    // apply once.
    const layerScratch = buffers.getLayer();
    if (!layerScratch) return;
    const layerContext = layerScratch.context;
    clearArea(document, layerContext, area);
    drawSource(layerContext, base.canvas, area);
    if (baseHasStroke) drawActiveStroke(document, layerContext, base, area);
    if (baseHasFloating) drawFloating(floating, layerContext, area);
    drawContent(target, layerScratch.canvas, base.opacity, base.blend, area);
    return;
  }

  const groupScratch = buffers.getGroup();
  if (!groupScratch) return;
  const groupContext = groupScratch.context;
  clearArea(document, groupContext, area);
  drawSource(groupContext, base.canvas, area);
  if (baseHasStroke) drawActiveStroke(document, groupContext, base, area);
  if (baseHasFloating) drawFloating(floating, groupContext, area);

  const layers = document.layers;
  for (let i = firstClipped; i < end; i++) {
    const layer = layers[i];
    if (!layer.visible) continue;

    const clipScratch = buffers.getClip();
    if (!clipScratch) continue;
    const clipContext = clipScratch.context;
    clearArea(document, clipContext, area);
    drawSource(clipContext, layer.canvas, area);

    if (hasStroke(document, layer)) {
      drawActiveStroke(document, clipContext, layer, area);
    }
    if (floating !== null && floating.layerId === layer.id) {
      drawFloating(floating, clipContext, area);
    }

    // While erasing the base, erase the clipped layers too so the preview
    // matches the base alpha they are clipped to.
    if (baseHasStroke && document.strokeErases) {
      drawStrokePixels(document, clipContext, "destination-out", area);
    }

    clipContext.save();
    if (area !== null) {
      clipContext.beginPath();
      clipContext.rect(area.x, area.y, area.width, area.height);
      clipContext.clip();
    }
    clipContext.globalCompositeOperation = "destination-in";
    drawSource(clipContext, base.canvas, area);
    clipContext.restore();

    drawContent(groupContext, clipScratch.canvas, layer.opacity, layer.blend, area);
  }

  drawContent(target, groupScratch.canvas, base.opacity, base.blend, area);
}

/** Draws a full source or only the sub-rectangle `area` at the same position. */
function drawSource(
  target: OffscreenCanvasRenderingContext2D,
  source: CanvasImageSource,
  area: Rect | null,
): void {
  if (area === null) {
    target.drawImage(source, 0, 0);
    return;
  }
  target.drawImage(
    source,
    area.x,
    area.y,
    area.width,
    area.height,
    area.x,
    area.y,
    area.width,
    area.height,
  );
}

function drawContent(
  target: OffscreenCanvasRenderingContext2D,
  content: CanvasImageSource,
  opacity: number,
  blend: Layer["blend"],
  area: Rect | null,
): void {
  target.globalAlpha = clamp01(opacity);
  target.globalCompositeOperation = blendToCompositeOperation(blend);
  drawSource(target, content, area);
  target.globalAlpha = 1;
  target.globalCompositeOperation = "source-over";
}

function drawActiveStroke(
  document: Document,
  target: OffscreenCanvasRenderingContext2D,
  layer: Layer,
  area: Rect | null,
): void {
  drawStrokePixels(
    document,
    target,
    document.strokeErases
      ? "destination-out"
      : layer.alphaLock
        ? "source-atop"
        : "source-over",
    area,
  );
}

function drawStrokePixels(
  document: Document,
  target: OffscreenCanvasRenderingContext2D,
  operation: GlobalCompositeOperation,
  area: Rect | null,
): void {
  target.globalAlpha = clamp01(document.strokeOpacity);
  target.globalCompositeOperation = operation;
  drawSource(
    target,
    document.strokeClipped
      ? document.clippedStrokeCanvas
      : document.strokeGrained
        ? document.grainedStrokeCanvas
        : document.strokeCanvas,
    area,
  );
  target.globalAlpha = 1;
  target.globalCompositeOperation = "source-over";
}

function drawFloating(
  floating: NonNullable<Document["floatingSelection"]>,
  target: OffscreenCanvasRenderingContext2D,
  area: Rect | null,
): void {
  if (area === null) {
    floating.drawInto(target);
    return;
  }
  target.save();
  target.beginPath();
  target.rect(area.x, area.y, area.width, area.height);
  target.clip();
  floating.drawInto(target);
  target.restore();
}

function hasStroke(document: Document, layer: Layer): boolean {
  return (
    document.strokeActive &&
    layer.visible &&
    layer.id === document.activeLayerId
  );
}

function clearArea(
  document: Document,
  context: OffscreenCanvasRenderingContext2D,
  area: Rect | null,
): void {
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalAlpha = 1;
  context.globalCompositeOperation = "source-over";
  if (area === null) {
    context.clearRect(0, 0, document.width, document.height);
  } else {
    context.clearRect(area.x, area.y, area.width, area.height);
  }
}

/**
 * Composites the layer stack into a reused document-sized canvas, then draws
 * that canvas through the viewport matrix. The composite is rebuilt only when
 * layer pixels or properties change, so pan, zoom, and rotation just redraw the
 * cached result.
 */
export class Canvas2DRenderer implements Renderer {
  readonly backend = "canvas2d" as const;
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly document: Document;
  private readonly viewport: Viewport;

  private documentCanvas: OffscreenCanvas | null = null;
  private documentContext: OffscreenCanvasRenderingContext2D | null = null;
  private buffers: CompositeBuffers | null = null;

  private compositeSignature = 0;
  /** Signature ignoring the active layer's pixel version, for stroke frames. */
  private compositeBaseSignature = 0;
  private compositeValid = false;
  /** Stroke preview state baked into the current composite, if any. */
  private previewActive = false;
  private previewLayerId = "";
  private previewGrained = false;
  private previewClipped = false;
  private previewErases = false;
  private previewOpacity = 1;

  private screenWidth = 0;
  private screenHeight = 0;
  private devicePixelRatio = 1;
  private dirty = false;
  private frameId: number | null = null;
  private shadowCanvas: OffscreenCanvas | null = null;
  private shadowContext: OffscreenCanvasRenderingContext2D | null = null;
  private shadowKeyA = 0;
  private shadowKeyB = 0;
  private shadowKeyC = 0;
  private shadowKeyD = 0;
  private shadowKeyWidth = 0;
  private shadowKeyHeight = 0;
  private shadowKeyDpr = 0;
  private shadowPadPx = 0;
  private shadowMinPx = 0;
  private shadowMinPy = 0;
  private antsTimer: number | null = null;
  private antsOffset = 0;
  private antsVersion = -1;
  private antsLoops: AntsLoop[] = [];

  /** Screen frame state for partial stroke redraws. */
  private screenFrameValid = false;
  private frameA = 0;
  private frameB = 0;
  private frameC = 0;
  private frameD = 0;
  private frameE = 0;
  private frameF = 0;
  private frameDpr = 0;
  private frameScreenWidth = 0;
  private frameScreenHeight = 0;
  private frameDocWidth = 0;
  private frameDocHeight = 0;
  /** Document-space region changed in the composite since the last screen draw. */
  private docDirtyValid = false;
  private docDirtyMinX = 0;
  private docDirtyMinY = 0;
  private docDirtyMaxX = 0;
  private docDirtyMaxY = 0;
  private compositeFullDirty = true;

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
    document.compositeCanvasProvider = this.provideCompositeCanvas;

    if (typeof globalThis.document !== "undefined") {
      globalThis.document.addEventListener(
        "visibilitychange",
        this.onVisibilityChange,
      );
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pageshow", this.onPageShow);
    }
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

  getCompositeCanvas(): OffscreenCanvas | null {
    if (!this.ensureBuffers()) return null;
    this.compositeIfNeeded();
    return this.documentCanvas;
  }

  private readonly provideCompositeCanvas = (): OffscreenCanvas | null => {
    const canvas = this.getCompositeCanvas();
    if (
      !canvas ||
      canvas.width !== this.document.width ||
      canvas.height !== this.document.height
    ) {
      return null;
    }
    return canvas;
  };

  destroy(): void {
    if (this.frameId !== null) {
      cancelAnimationFrame(this.frameId);
      this.frameId = null;
    }

    this.stopAntsTimer();
    this.antsLoops = [];
    this.antsVersion = -1;
    if (typeof globalThis.document !== "undefined") {
      globalThis.document.removeEventListener(
        "visibilitychange",
        this.onVisibilityChange,
      );
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pageshow", this.onPageShow);
    }

    if (this.document.compositeCanvasProvider === this.provideCompositeCanvas) {
      this.document.compositeCanvasProvider = null;
    }
    // Shrink replaced backing stores immediately. iOS/iPadOS WebKit keeps
    // canvas memory until GC otherwise, which counts toward its per-page cap.
    releaseCanvas(this.documentCanvas);
    this.documentCanvas = null;
    this.documentContext = null;
    this.buffers?.dispose();
    this.buffers = null;
    this.compositeValid = false;
    this.previewActive = false;
    this.screenFrameValid = false;
    this.docDirtyValid = false;
    this.compositeFullDirty = true;
    releaseCanvas(this.shadowCanvas);
    this.shadowCanvas = null;
    this.shadowContext = null;
    this.shadowKeyDpr = 0;
  }

  private readonly onVisibilityChange = () => {
    this.syncAntsTimer();
    if (
      typeof globalThis.document === "undefined" ||
      globalThis.document.visibilityState === "visible"
    ) {
      this.invalidateAfterResume();
    }
    this.markDirty();
  };

  private readonly onPageShow = () => {
    this.invalidateAfterResume();
    this.markDirty();
  };

  /**
   * WebKit can discard canvas backing stores while a page is hidden or in the
   * background. Drop every cached frame so the next draw rebuilds the composite
   * from the layer canvases instead of presenting a cleared cache as black.
   */
  private invalidateAfterResume(): void {
    this.compositeValid = false;
    this.compositeFullDirty = true;
    this.docDirtyValid = false;
    this.screenFrameValid = false;
    this.previewActive = false;
  }

  private readonly antsTick = () => {
    if (
      typeof globalThis.document !== "undefined" &&
      globalThis.document.visibilityState !== "visible"
    ) {
      return;
    }

    this.antsOffset = (this.antsOffset + 1) % ANTS_OFFSET_CYCLE;
    this.markDirty();
  };

  /** Starts or stops the marching-ants timer as the selection appears. */
  private syncAntsTimer(): void {
    if (typeof window === "undefined") return;

    const visible =
      typeof globalThis.document === "undefined" ||
      globalThis.document.visibilityState === "visible";
    const shouldRun =
      visible &&
      !this.document.selection.isEmpty() &&
      this.document.floatingSelection === null;

    if (shouldRun) {
      if (this.antsTimer === null) {
        this.antsTimer = window.setInterval(
          this.antsTick,
          ANTS_TICK_MS,
        );
      }
      return;
    }

    this.stopAntsTimer();
  }

  private stopAntsTimer(): void {
    if (this.antsTimer === null) return;
    window.clearInterval(this.antsTimer);
    this.antsTimer = null;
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

    const perfStart = perf.enabled ? performance.now() : 0;
    this.compositeIfNeeded();
    const drawStart = perf.enabled ? performance.now() : 0;

    const context = this.context;
    const dpr = this.devicePixelRatio;
    const m = this.viewport.matrix;
    const composite = this.documentCanvas;

    const canPartial =
      composite !== null &&
      this.screenFrameValid &&
      !this.compositeFullDirty &&
      this.docDirtyValid &&
      this.frameA === m.a &&
      this.frameB === m.b &&
      this.frameC === m.c &&
      this.frameD === m.d &&
      this.frameE === m.e &&
      this.frameF === m.f &&
      this.frameDpr === dpr &&
      this.frameScreenWidth === this.screenWidth &&
      this.frameScreenHeight === this.screenHeight &&
      this.frameDocWidth === this.document.width &&
      this.frameDocHeight === this.document.height;

    if (canPartial && composite) {
      this.drawPartial(context, composite, m, dpr);
    } else {
      this.drawFull(context, composite, m, dpr);
    }
    const drawEnd = perf.enabled ? performance.now() : 0;

    this.docDirtyValid = false;
    this.compositeFullDirty = false;

    if (!composite) {
      this.screenFrameValid = false;
      if (perf.enabled) {
        perf.recordFrame(canPartial, perfStart, drawStart, drawEnd, performance.now());
      }
      return;
    }

    this.drawSelectionPreview(context);
    this.drawSelectionAnts(context);
    this.drawTransformHandles(context);
    this.syncAntsTimer();

    this.screenFrameValid = true;
    this.frameA = m.a;
    this.frameB = m.b;
    this.frameC = m.c;
    this.frameD = m.d;
    this.frameE = m.e;
    this.frameF = m.f;
    this.frameDpr = dpr;
    this.frameScreenWidth = this.screenWidth;
    this.frameScreenHeight = this.screenHeight;
    this.frameDocWidth = this.document.width;
    this.frameDocHeight = this.document.height;

    if (perf.enabled) {
      perf.recordFrame(canPartial, perfStart, drawStart, drawEnd, performance.now());
    }
  }

  /** Full background, cached shadow, cached composite, and overlays. */
  private drawFull(
    context: CanvasRenderingContext2D,
    composite: OffscreenCanvas | null,
    m: { a: number; b: number; c: number; d: number; e: number; f: number },
    dpr: number,
  ): void {
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.fillStyle = BACKGROUND_COLOR;
    context.fillRect(0, 0, this.screenWidth, this.screenHeight);

    this.drawShadow(context);
    if (!composite) return;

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

  /**
   * Redraws only the screen-space area covered by the composite region changed
   * since the previous frame. An integer, axis-aligned device-pixel clip keeps
   * the Canvas2D clip cheap (no antialiased path layer) and lets the cached
   * shadow stay intact outside the clip.
   */
  private drawPartial(
    context: CanvasRenderingContext2D,
    composite: OffscreenCanvas,
    m: { a: number; b: number; c: number; d: number; e: number; f: number },
    dpr: number,
  ): void {
    const document = this.document;
    const left = Math.max(0, Math.floor(this.docDirtyMinX) - 1);
    const top = Math.max(0, Math.floor(this.docDirtyMinY) - 1);
    const right = Math.min(document.width, Math.ceil(this.docDirtyMaxX) + 1);
    const bottom = Math.min(document.height, Math.ceil(this.docDirtyMaxY) + 1);
    if (right <= left || bottom <= top) return;

    // Screen-space bounding box of the dirty document rect (handles rotation).
    const x0 = m.a * left + m.c * top + m.e;
    const y0 = m.b * left + m.d * top + m.f;
    const x1 = m.a * right + m.c * top + m.e;
    const y1 = m.b * right + m.d * top + m.f;
    const x2 = m.a * right + m.c * bottom + m.e;
    const y2 = m.b * right + m.d * bottom + m.f;
    const x3 = m.a * left + m.c * bottom + m.e;
    const y3 = m.b * left + m.d * bottom + m.f;
    const pad = 2;
    const minX = Math.max(0, Math.floor((Math.min(x0, x1, x2, x3) - pad) * dpr));
    const minY = Math.max(0, Math.floor((Math.min(y0, y1, y2, y3) - pad) * dpr));
    const maxX = Math.min(
      Math.round(this.screenWidth * dpr),
      Math.ceil((Math.max(x0, x1, x2, x3) + pad) * dpr),
    );
    const maxY = Math.min(
      Math.round(this.screenHeight * dpr),
      Math.ceil((Math.max(y0, y1, y2, y3) + pad) * dpr),
    );
    if (maxX <= minX || maxY <= minY) return;

    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.beginPath();
    context.rect(minX, minY, maxX - minX, maxY - minY);
    context.clip();

    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.fillStyle = BACKGROUND_COLOR;
    context.fillRect(0, 0, this.screenWidth, this.screenHeight);
    this.drawShadow(context);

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
    context.drawImage(composite, 0, 0);
    context.restore();
  }

  /** Screen-space transform box, eight handles, rotate handle, pivot dot. */
  private drawTransformHandles(context: CanvasRenderingContext2D): void {
    const floating = this.document.floatingSelection;
    if (!floating) return;

    floating.frame.update(floating, this.viewport);
    const frame = floating.frame;
    const dpr = this.devicePixelRatio;

    context.save();
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.setLineDash([]);
    context.lineJoin = "round";

    // Oriented bounding box.
    context.beginPath();
    context.moveTo(frame.corners[0], frame.corners[1]);
    for (let i = 1; i < 4; i++) {
      context.lineTo(frame.corners[i * 2], frame.corners[i * 2 + 1]);
    }
    context.closePath();
    context.lineWidth = 2;
    context.strokeStyle = "rgba(0, 0, 0, 0.65)";
    context.stroke();
    context.lineWidth = 1;
    context.strokeStyle = "rgba(255, 255, 255, 0.95)";
    context.stroke();

    const handleHalf = 7;
    const hitSize = 14;
    for (let i = 0; i < 8; i++) {
      const x = frame.handles[i * 2];
      const y = frame.handles[i * 2 + 1];
      context.fillStyle = "rgba(255, 255, 255, 0.95)";
      context.fillRect(
        x - handleHalf,
        y - handleHalf,
        hitSize,
        hitSize,
      );
      context.strokeStyle = "rgba(25, 25, 25, 0.9)";
      context.lineWidth = 1;
      context.strokeRect(
        x - handleHalf,
        y - handleHalf,
        hitSize,
        hitSize,
      );
    }

    // Rotation handle.
    context.beginPath();
    context.moveTo(frame.topMidX, frame.topMidY);
    context.lineTo(frame.rotateX, frame.rotateY);
    context.lineWidth = 1;
    context.strokeStyle = "rgba(255, 255, 255, 0.95)";
    context.stroke();
    context.beginPath();
    context.arc(frame.rotateX, frame.rotateY, 6, 0, Math.PI * 2);
    context.fillStyle = "rgba(255, 255, 255, 0.95)";
    context.fill();
    context.strokeStyle = "rgba(25, 25, 25, 0.9)";
    context.stroke();

    // Center pivot.
    context.beginPath();
    context.arc(frame.centerX, frame.centerY, 3.5, 0, Math.PI * 2);
    context.fillStyle = "rgba(20, 20, 20, 0.9)";
    context.fill();
    context.strokeStyle = "rgba(255, 255, 255, 0.95)";
    context.lineWidth = 1;
    context.stroke();

    context.restore();
  }

  /**
   * Live rectangle/ellipse/lasso outline while the select pointer is down.
   * Drawn in document space so rotation and viewport scale stay correct.
   */
  private drawSelectionPreview(context: CanvasRenderingContext2D): void {
    const preview = this.document.selectionPreview;
    if (!preview) return;

    const matrix = this.viewport.matrix;
    const dpr = this.devicePixelRatio;
    const zoom = Math.max(0.0001, this.viewport.zoom);
    const dash = ANTS_DASH_LENGTH / zoom;

    context.save();
    context.setTransform(
      dpr * matrix.a,
      dpr * matrix.b,
      dpr * matrix.c,
      dpr * matrix.d,
      dpr * matrix.e,
      dpr * matrix.f,
    );
    context.lineWidth = 1 / zoom;
    context.lineCap = "butt";
    context.lineJoin = "round";

    context.beginPath();
    if (preview.shape === "rect") {
      const left = Math.min(preview.startDocX, preview.currentDocX);
      const top = Math.min(preview.startDocY, preview.currentDocY);
      const width = Math.abs(preview.currentDocX - preview.startDocX);
      const height = Math.abs(preview.currentDocY - preview.startDocY);
      context.rect(left, top, width, height);
    } else if (preview.shape === "ellipse") {
      const centerX = (preview.startDocX + preview.currentDocX) * 0.5;
      const centerY = (preview.startDocY + preview.currentDocY) * 0.5;
      const radiusX = Math.abs(preview.currentDocX - preview.startDocX) * 0.5;
      const radiusY = Math.abs(preview.currentDocY - preview.startDocY) * 0.5;
      context.ellipse(
        centerX,
        centerY,
        radiusX,
        radiusY,
        0,
        0,
        Math.PI * 2,
      );
    } else if (preview.pointCount > 0) {
      context.moveTo(preview.points[0], preview.points[1]);
      for (let i = 1; i < preview.pointCount; i++) {
        context.lineTo(preview.points[i * 2], preview.points[i * 2 + 1]);
      }
    }

    context.setLineDash([]);
    context.strokeStyle = "rgba(0, 0, 0, 0.75)";
    context.stroke();
    context.setLineDash([dash, dash]);
    context.strokeStyle = "rgba(255, 255, 255, 0.95)";
    context.stroke();
    context.restore();
  }

  /**
   * Marching ants over the cached selection outline. Segments are converted
   * to screen space so the 1px line and 4/4 dash stay constant at any zoom.
   */
  private drawSelectionAnts(context: CanvasRenderingContext2D): void {
    const selection = this.document.selection;
    if (selection.isEmpty()) return;
    if (this.document.floatingSelection !== null) return;

    const loops = this.ensureAntsLoops();
    if (loops.length === 0) return;

    const matrix = this.viewport.matrix;
    const dpr = this.devicePixelRatio;
    const screenWidth = this.screenWidth;
    const screenHeight = this.screenHeight;
    const left = -ANTS_CULL_PADDING;
    const top = -ANTS_CULL_PADDING;
    const right = screenWidth + ANTS_CULL_PADDING;
    const bottom = screenHeight + ANTS_CULL_PADDING;

    context.save();
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.lineWidth = 1;
    context.lineCap = "butt";
    context.lineJoin = "round";
    context.beginPath();

    for (const loop of loops) {
      // Conservative bounding-box cull in screen space. Rotation makes the
      // box larger than necessary, which is fine.
      const x0 =
        matrix.a * loop.minDocX + matrix.c * loop.minDocY + matrix.e;
      const y0 =
        matrix.b * loop.minDocX + matrix.d * loop.minDocY + matrix.f;
      const x1 =
        matrix.a * loop.maxDocX + matrix.c * loop.minDocY + matrix.e;
      const y1 =
        matrix.b * loop.maxDocX + matrix.d * loop.minDocY + matrix.f;
      const x2 =
        matrix.a * loop.maxDocX + matrix.c * loop.maxDocY + matrix.e;
      const y2 =
        matrix.b * loop.maxDocX + matrix.d * loop.maxDocY + matrix.f;
      const x3 =
        matrix.a * loop.minDocX + matrix.c * loop.maxDocY + matrix.e;
      const y3 =
        matrix.b * loop.minDocX + matrix.d * loop.maxDocY + matrix.f;

      const minX = Math.min(x0, x1, x2, x3);
      const maxX = Math.max(x0, x1, x2, x3);
      const minY = Math.min(y0, y1, y2, y3);
      const maxY = Math.max(y0, y1, y2, y3);
      if (maxX < left || minX > right || maxY < top || minY > bottom) {
        continue;
      }

      const points = loop.points;
      if (points.length < 4) continue;

      context.moveTo(
        matrix.a * points[0] + matrix.c * points[1] + matrix.e,
        matrix.b * points[0] + matrix.d * points[1] + matrix.f,
      );
      for (let i = 1; i < points.length / 2; i++) {
        const docX = points[i * 2];
        const docY = points[i * 2 + 1];
        context.lineTo(
          matrix.a * docX + matrix.c * docY + matrix.e,
          matrix.b * docX + matrix.d * docY + matrix.f,
        );
      }
    }

    context.setLineDash([]);
    context.strokeStyle = "rgba(0, 0, 0, 0.9)";
    context.stroke();

    context.setLineDash([ANTS_DASH_LENGTH, ANTS_DASH_LENGTH]);
    context.lineDashOffset = -this.antsOffset;
    context.strokeStyle = "rgba(255, 255, 255, 0.95)";
    context.stroke();
    context.restore();
  }

  /**
   * Stitches marching-squares segments into closed polylines so the dash
   * pattern runs continuously around each contour. Cached by selection
   * version, since segment order is stable until the mask changes.
   */
  private ensureAntsLoops(): AntsLoop[] {
    const selection = this.document.selection;
    if (this.antsVersion === selection.version) return this.antsLoops;

    this.antsVersion = selection.version;
    this.antsLoops = buildAntsLoops(selection.getOutline());
    return this.antsLoops;
  }

  private drawShadow(context: CanvasRenderingContext2D): void {
    const m = this.viewport.matrix;
    const width = this.document.width;
    const height = this.document.height;
    const dpr = this.devicePixelRatio;

    if (
      this.shadowCanvas &&
      this.shadowContext &&
      this.shadowKeyA === m.a &&
      this.shadowKeyB === m.b &&
      this.shadowKeyC === m.c &&
      this.shadowKeyD === m.d &&
      this.shadowKeyWidth === width &&
      this.shadowKeyHeight === height &&
      this.shadowKeyDpr === dpr
    ) {
      context.drawImage(
        this.shadowCanvas,
        m.e + (this.shadowMinPx - this.shadowPadPx) / dpr,
        m.f + (this.shadowMinPy - this.shadowPadPx) / dpr,
        this.shadowCanvas.width / dpr,
        this.shadowCanvas.height / dpr,
      );
      return;
    }

    // Linear (translation-free) screen-space quad in device pixels. The
    // blurred shadow is isotropic, so it only needs rebuilding when zoom,
    // rotation, document size, or DPR changes; panning and stroke frames reuse
    // the cached bitmap.
    const p1x = m.a * width * dpr;
    const p1y = m.b * width * dpr;
    const p2x = m.c * height * dpr;
    const p2y = m.d * height * dpr;
    const p3x = p1x + p2x;
    const p3y = p1y + p2y;
    const minPx = Math.min(0, p1x, p2x, p3x);
    const maxPx = Math.max(0, p1x, p2x, p3x);
    const minPy = Math.min(0, p1y, p2y, p3y);
    const maxPy = Math.max(0, p1y, p2y, p3y);
    const padPx = SHADOW_BLUR + Math.abs(SHADOW_OFFSET_Y) + 4;
    const pixelWidth = Math.ceil(maxPx - minPx + padPx * 2);
    const pixelHeight = Math.ceil(maxPy - minPy + padPx * 2);
    const maxDeviceDim =
      Math.max(this.screenWidth, this.screenHeight) * dpr + padPx * 2;
    const maxDeviceArea =
      Math.max(1, this.screenWidth * dpr * this.screenHeight * dpr) * 2;

    if (
      pixelWidth <= maxDeviceDim &&
      pixelHeight <= maxDeviceDim &&
      pixelWidth * pixelHeight <= maxDeviceArea
    ) {
      this.shadowKeyA = m.a;
      this.shadowKeyB = m.b;
      this.shadowKeyC = m.c;
      this.shadowKeyD = m.d;
      this.shadowKeyWidth = width;
      this.shadowKeyHeight = height;
      this.shadowKeyDpr = dpr;
      this.shadowPadPx = padPx;
      this.shadowMinPx = minPx;
      this.shadowMinPy = minPy;

      if (
        !this.shadowCanvas ||
        this.shadowCanvas.width !== pixelWidth ||
        this.shadowCanvas.height !== pixelHeight
      ) {
        releaseCanvas(this.shadowCanvas);
        this.shadowCanvas = new OffscreenCanvas(pixelWidth, pixelHeight);
        this.shadowContext = this.shadowCanvas.getContext("2d");
      }

      const shadowContext = this.shadowContext;
      if (shadowContext) {
        shadowContext.setTransform(1, 0, 0, 1, 0, 0);
        shadowContext.clearRect(0, 0, pixelWidth, pixelHeight);
        shadowContext.shadowColor = "rgba(0, 0, 0, 0.55)";
        shadowContext.shadowBlur = SHADOW_BLUR;
        shadowContext.shadowOffsetY = SHADOW_OFFSET_Y;
        const offsetX = -minPx + padPx;
        const offsetY = -minPy + padPx;
        shadowContext.beginPath();
        shadowContext.moveTo(offsetX, offsetY);
        shadowContext.lineTo(p1x + offsetX, p1y + offsetY);
        shadowContext.lineTo(p3x + offsetX, p3y + offsetY);
        shadowContext.lineTo(p2x + offsetX, p2y + offsetY);
        shadowContext.closePath();
        shadowContext.fillStyle = BACKGROUND_COLOR;
        shadowContext.fill();
        shadowContext.shadowColor = "transparent";
        shadowContext.shadowBlur = 0;
        shadowContext.shadowOffsetY = 0;

        context.drawImage(
          this.shadowCanvas,
          m.e + (minPx - padPx) / dpr,
          m.f + (minPy - padPx) / dpr,
          pixelWidth / dpr,
          pixelHeight / dpr,
        );
        return;
      }
    }

    // Zoomed far enough that the quad is much larger than the viewport: draw
    // directly so the canvas stays bounded.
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

    releaseCanvas(this.documentCanvas);
    this.documentCanvas = new OffscreenCanvas(width, height);
    this.documentContext = this.documentCanvas.getContext("2d");
    this.buffers?.dispose();
    this.buffers = createCompositeBuffers(width, height);
    this.compositeValid = false;
    this.compositeFullDirty = true;
    this.docDirtyValid = false;
    this.screenFrameValid = false;

    return this.documentContext !== null && this.buffers !== null;
  }

  private markCompositeRegionDirty(rect: Rect): void {
    const minX = rect.x;
    const minY = rect.y;
    const maxX = rect.x + rect.width;
    const maxY = rect.y + rect.height;
    if (!this.docDirtyValid) {
      this.docDirtyMinX = minX;
      this.docDirtyMinY = minY;
      this.docDirtyMaxX = maxX;
      this.docDirtyMaxY = maxY;
      this.docDirtyValid = true;
      return;
    }
    if (minX < this.docDirtyMinX) this.docDirtyMinX = minX;
    if (minY < this.docDirtyMinY) this.docDirtyMinY = minY;
    if (maxX > this.docDirtyMaxX) this.docDirtyMaxX = maxX;
    if (maxY > this.docDirtyMaxY) this.docDirtyMaxY = maxY;
  }

  /**
   * Rebuilds the document composite only when layer pixels, properties, order,
   * or the active stroke target changed. While a stroke is active, only the
   * dirty rectangle touched since the last frame is recomposited; panning and
   * zooming reuse the cached composite.
   */
  private compositeIfNeeded(): void {
    const document = this.document;

    if (document.strokeActive) {
      const baseSignature = this.layerSignature(true);
      const dirty = document.consumeStrokeDirtyRect();

      if (this.compositeValid && baseSignature === this.compositeBaseSignature) {
        if (dirty === null) {
          // No new pixels since the last composite (for example a marching
          // ants tick): keep the cache as is.
          if (this.previewActive && this.previewMatches()) return;
          if (!this.previewActive) return;
          this.fullComposite();
          return;
        }

        if (
          document.floatingSelection === null &&
          (!this.previewActive || this.previewMatches())
        ) {
          const target = this.documentContext;
          const buffers = this.buffers;
          if (target && buffers) {
            const compositeStart = perf.enabled ? performance.now() : 0;
            compositeDocumentRegion(document, target, buffers, dirty);
            if (perf.enabled) {
              perf.recordComposite(
                "partial",
                performance.now() - compositeStart,
                dirty.width * dirty.height,
              );
            }
            this.markCompositeRegionDirty(dirty);
            this.compositeBaseSignature = baseSignature;
            this.compositeSignature = this.layerSignature(false);
            this.rememberPreview();
            this.compositeValid = true;
            return;
          }
        }
      }

      this.fullComposite();
      return;
    }

    document.clearStrokeDirty();
    const signature = this.layerSignature(false);
    if (this.compositeValid && signature === this.compositeSignature) return;
    this.fullComposite();
  }

  private previewMatches(): boolean {
    const document = this.document;
    return (
      this.previewLayerId === document.activeLayerId &&
      this.previewGrained === document.strokeGrained &&
      this.previewClipped === document.strokeClipped &&
      this.previewErases === document.strokeErases &&
      this.previewOpacity === document.strokeOpacity
    );
  }

  private rememberPreview(): void {
    const document = this.document;
    this.previewActive = document.strokeActive;
    if (!this.previewActive) return;
    this.previewLayerId = document.activeLayerId;
    this.previewGrained = document.strokeGrained;
    this.previewClipped = document.strokeClipped;
    this.previewErases = document.strokeErases;
    this.previewOpacity = document.strokeOpacity;
  }

  private fullComposite(): void {
    const target = this.documentContext;
    const buffers = this.buffers;
    if (!target || !buffers) return;

    const compositeStart = perf.enabled ? performance.now() : 0;
    compositeDocument(this.document, target, buffers);
    if (perf.enabled) {
      perf.recordComposite(
        "full",
        performance.now() - compositeStart,
        this.document.width * this.document.height,
      );
    }
    this.compositeFullDirty = true;
    this.docDirtyValid = false;
    this.compositeSignature = this.layerSignature(false);
    this.compositeBaseSignature = this.layerSignature(true);
    this.compositeValid = true;
    this.rememberPreview();
  }

  private layerSignature(ignoreActiveLayerPixels: boolean): number {
    return computeLayerSignature(this.document, ignoreActiveLayerPixels);
  }
}

/**
 * Hashes layer properties, order, active target, and pixel versions read by
 * the compositor. Shared by the Canvas2D and WebGL2 renderers.
 */
export function computeLayerSignature(
  document: Document,
  ignoreActiveLayerPixels: boolean,
): number {
  let hash = FNV_OFFSET_BASIS;
  const layers = document.layers;
  const activeLayerId = document.activeLayerId;

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    hash = hashString(hash, layer.id);
    hash = hashNumber(hash, layer.visible ? 1 : 0);
    hash = hashNumber(hash, layer.clipped ? 1 : 0);
    if (!(ignoreActiveLayerPixels && layer.id === activeLayerId)) {
      hash = hashNumber(hash, layer.dirtyVersion);
    }
    hash = hashNumber(hash, Math.round(layer.opacity * 1000));
    hash = hashNumber(hash, BLEND_MODES.indexOf(layer.blend));
  }

  hash = hashNumber(hash, document.transformVersion);
  hash = hashNumber(hash, document.externalPixelVersion);
  return hashString(hash, activeLayerId);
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

/**
 * Joins unordered marching-squares segments into closed polylines. Shared
 * endpoints are bit-identical because the mask tracer computes both sides of
 * an edge with the same formula, so exact float keys are safe here.
 */
const ANT_KEY_BASE = 65536;

/** Outline coordinates are multiples of 0.5, so doubled ints fit a number key. */
function antsPointKey(x: number, y: number): number {
  return Math.round(x * 2) * ANT_KEY_BASE + Math.round(y * 2);
}

export function buildAntsLoops(outline: Float32Array): AntsLoop[] {
  const segmentCount = Math.floor(outline.length / 4);
  if (segmentCount === 0) return [];

  const adjacency = new Map<number, number[]>();

  for (let i = 0; i < segmentCount; i++) {
    const base = i * 4;
    const startKey = antsPointKey(outline[base], outline[base + 1]);
    const endKey = antsPointKey(outline[base + 2], outline[base + 3]);

    const starts = adjacency.get(startKey);
    if (starts) starts.push(i);
    else adjacency.set(startKey, [i]);

    const ends = adjacency.get(endKey);
    if (ends) ends.push(i);
    else adjacency.set(endKey, [i]);
  }

  const used = new Uint8Array(segmentCount);
  const loops: AntsLoop[] = [];

  for (let start = 0; start < segmentCount; start++) {
    if (used[start] !== 0) continue;
    used[start] = 1;

    const base = start * 4;
    const startX = outline[base];
    const startY = outline[base + 1];
    const endX = outline[base + 2];
    const endY = outline[base + 3];
    const startKey = antsPointKey(startX, startY);
    let currentKey = antsPointKey(endX, endY);
    const points: number[] = [startX, startY, endX, endY];

    // A closed contour returns to its first endpoint. Guards stop malformed
    // or open contours from looping forever.
    let guard = segmentCount;
    while (currentKey !== startKey && guard-- > 0) {
      const candidates = adjacency.get(currentKey);
      if (!candidates) break;

      let next = -1;
      for (let i = 0; i < candidates.length; i++) {
        if (used[candidates[i]] === 0) {
          next = candidates[i];
          break;
        }
      }
      if (next < 0) break;

      used[next] = 1;
      const nextBase = next * 4;
      const x1 = outline[nextBase];
      const y1 = outline[nextBase + 1];
      const x2 = outline[nextBase + 2];
      const y2 = outline[nextBase + 3];
      const key1 = antsPointKey(x1, y1);
      const key2 = antsPointKey(x2, y2);

      if (key1 === currentKey) {
        points.push(x2, y2);
        currentKey = key2;
      } else {
        points.push(x1, y1);
        currentKey = key1;
      }
    }

    if (points.length < 4) continue;

    let minDocX = points[0];
    let maxDocX = points[0];
    let minDocY = points[1];
    let maxDocY = points[1];
    for (let i = 2; i < points.length; i += 2) {
      if (points[i] < minDocX) minDocX = points[i];
      if (points[i] > maxDocX) maxDocX = points[i];
      if (points[i + 1] < minDocY) minDocY = points[i + 1];
      if (points[i + 1] > maxDocY) maxDocY = points[i + 1];
    }

    loops.push({
      points: Float32Array.from(points),
      minDocX,
      minDocY,
      maxDocX,
      maxDocY,
    });
  }

  return loops;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** Frees an offscreen canvas backing store now instead of waiting for GC. */
export function releaseCanvas(canvas: OffscreenCanvas | null): void {
  if (!canvas) return;
  canvas.width = 1;
  canvas.height = 1;
}
