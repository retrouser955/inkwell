import type { Document } from "./document";
import { toHex } from "./color";
import type { Renderer } from "./renderer";

export type EyedropperSize = 1 | 3 | 5 | 9;
export type EyedropperSource = "all" | "layer";

export interface SampledColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** A pixel coordinate inside an image, in bitmap pixels. */
export interface BitmapPoint {
  x: number;
  y: number;
}

/**
 * Maps a reference window's content point (CSS pixels below the header) to a
 * bitmap pixel through the window's pan, zoom, and horizontal flip. Writes into
 * `out` so sampling never allocates.
 */
export function referenceScreenToBitmap(
  localX: number,
  localY: number,
  contentWidth: number,
  contentHeight: number,
  bitmapWidth: number,
  bitmapHeight: number,
  viewZoom: number,
  viewPanX: number,
  viewPanY: number,
  flipX: boolean,
  out: BitmapPoint,
): BitmapPoint {
  const zoom = viewZoom > 0 ? viewZoom : 1;
  const flip = flipX ? -1 : 1;

  out.x =
    bitmapWidth / 2 +
    (localX - contentWidth / 2 - viewPanX) / (flip * zoom);
  out.y =
    bitmapHeight / 2 + (localY - contentHeight / 2 - viewPanY) / zoom;
  return out;
}


const SAMPLE_MAX = 9;
const LOUPE_SIZE = 11;
const LOUPE_HALF = (LOUPE_SIZE - 1) / 2;
const LOUPE_RADIUS = 60;
const LOUPE_RING = 7;
const LOUPE_OFFSET = 90;
const LOUPE_MARGIN = 8;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

function averageRegion(data: Uint8ClampedArray, regionSize: number): SampledColor | null {
  let alphaSum = 0;
  let redSum = 0;
  let greenSum = 0;
  let blueSum = 0;

  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];
    alphaSum += alpha;
    redSum += data[index] * alpha;
    greenSum += data[index + 1] * alpha;
    blueSum += data[index + 2] * alpha;
  }

  if (alphaSum === 0) return null;

  const pixelCount = regionSize * regionSize;
  return {
    r: Math.round(redSum / alphaSum),
    g: Math.round(greenSum / alphaSum),
    b: Math.round(blueSum / alphaSum),
    a: Math.round(alphaSum / pixelCount),
  };
}

/**
 * Reads tiny color samples and loupe pixels from the composited artwork. The
 * scratch canvases are reused so picking never allocates document-sized data.
 */
export class Eyedropper {
  private readonly sampleCanvas: OffscreenCanvas;
  private readonly sampleContext: OffscreenCanvasRenderingContext2D;
  private readonly loupeCanvas: OffscreenCanvas;
  private readonly loupeContext: OffscreenCanvasRenderingContext2D;
  private readonly loupeImage = new ImageData(LOUPE_SIZE, LOUPE_SIZE);
  private source: CanvasImageSource | null = null;
  private sourceWidth = 0;
  private sourceHeight = 0;
  /** GPU composite readback path, used instead of an OffscreenCanvas. */
  private compositeRenderer: Renderer | null = null;

  constructor() {
    this.sampleCanvas = new OffscreenCanvas(SAMPLE_MAX, SAMPLE_MAX);
    const sampleContext = this.sampleCanvas.getContext("2d", {
      willReadFrequently: true,
    });
    this.loupeCanvas = new OffscreenCanvas(LOUPE_SIZE, LOUPE_SIZE);
    const loupeContext = this.loupeCanvas.getContext("2d", {
      willReadFrequently: true,
    });

    if (!sampleContext || !loupeContext) {
      throw new Error("Eyedropper scratch canvas is not available.");
    }

    this.sampleContext = sampleContext;
    this.loupeContext = loupeContext;
  }

  /**
   * Averages a square region under the pointer. `all` uses the renderer's
   * unfiltered document composite; `layer` reads the active layer only.
   * RGB is unpremultiplied and weighted by alpha.
   */
  sample(
    doc: Document,
    renderer: Renderer,
    docX: number,
    docY: number,
    size: EyedropperSize,
    source: EyedropperSource,
  ): SampledColor | null {
    if (source === "all" && renderer.readCompositeRegion) {
      return this.sampleGpuComposite(
        renderer,
        doc.width,
        doc.height,
        docX,
        docY,
        size,
      );
    }

    const canvas =
      source === "all"
        ? renderer.getCompositeCanvas()
        : doc.activeLayer.canvas;
    if (!canvas) return null;

    this.compositeRenderer = null;
    return this.sampleRegion(
      canvas,
      doc.width,
      doc.height,
      docX,
      docY,
      size,
    );
  }

  private regionRect(
    sourceWidth: number,
    sourceHeight: number,
    x: number,
    y: number,
    size: EyedropperSize,
  ): { x: number; y: number; size: number } {
    const regionSize = Math.min(size, sourceWidth, sourceHeight);
    const centerX = clamp(Math.round(x), 0, sourceWidth - 1);
    const centerY = clamp(Math.round(y), 0, sourceHeight - 1);
    const half = Math.floor(regionSize / 2);
    return {
      x: clamp(centerX - half, 0, sourceWidth - regionSize),
      y: clamp(centerY - half, 0, sourceHeight - regionSize),
      size: regionSize,
    };
  }

  private sampleGpuComposite(
    renderer: Renderer,
    sourceWidth: number,
    sourceHeight: number,
    x: number,
    y: number,
    size: EyedropperSize,
  ): SampledColor | null {
    if (sourceWidth <= 0 || sourceHeight <= 0) return null;
    const rect = this.regionRect(sourceWidth, sourceHeight, x, y, size);
    const image = renderer.readCompositeRegion?.(
      rect.x,
      rect.y,
      rect.size,
      rect.size,
    );
    if (!image) return null;

    this.source = null;
    this.compositeRenderer = renderer;
    this.sourceWidth = sourceWidth;
    this.sourceHeight = sourceHeight;
    return averageRegion(image.data, rect.size);
  }

  /**
   * Samples a reference bitmap at a bitmap-pixel coordinate. The bitmap keeps
   * its original colors, so grayscale previews still pick true colors.
   */
  sampleImage(
    image: ImageBitmap,
    pixelX: number,
    pixelY: number,
    size: EyedropperSize,
  ): SampledColor | null {
    return this.sampleRegion(
      image,
      image.width,
      image.height,
      pixelX,
      pixelY,
      size,
    );
  }

  /**
   * Averages a square region from any source. RGB is unpremultiplied and
   * weighted by alpha, matching the document sampler.
   */
  private sampleRegion(
    source: CanvasImageSource,
    sourceWidth: number,
    sourceHeight: number,
    x: number,
    y: number,
    size: EyedropperSize,
  ): SampledColor | null {
    this.source = source;
    this.sourceWidth = sourceWidth;
    this.sourceHeight = sourceHeight;
    this.compositeRenderer = null;

    if (sourceWidth <= 0 || sourceHeight <= 0) return null;

    const rect = this.regionRect(sourceWidth, sourceHeight, x, y, size);
    const regionSize = rect.size;

    const context = this.sampleContext;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.clearRect(0, 0, SAMPLE_MAX, SAMPLE_MAX);
    context.drawImage(
      source,
      rect.x,
      rect.y,
      regionSize,
      regionSize,
      0,
      0,
      regionSize,
      regionSize,
    );

    const data = context.getImageData(
      0,
      0,
      regionSize,
      regionSize,
    ).data;
    return averageRegion(data, regionSize);
  }

  /**
   * Fills the reusable 11x11 image with the pixels around the pointer. Near
   * document edges the missing cells stay transparent so the sample stays
   * centered instead of shifting.
   */
  getLoupePixels(docX: number, docY: number): ImageData {
    const context = this.loupeContext;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.clearRect(0, 0, LOUPE_SIZE, LOUPE_SIZE);

    const gpuRenderer = this.compositeRenderer;
    if (gpuRenderer && gpuRenderer.readCompositeRegion) {
      const centerX = clamp(Math.round(docX), 0, this.sourceWidth - 1);
      const centerY = clamp(Math.round(docY), 0, this.sourceHeight - 1);
      const image = gpuRenderer.readCompositeRegion(
        centerX - LOUPE_HALF,
        centerY - LOUPE_HALF,
        LOUPE_SIZE,
        LOUPE_SIZE,
      );
      if (image) this.loupeImage.data.set(image.data);
      return this.loupeImage;
    }

    const source = this.source;
    if (source) {
      const centerX = clamp(Math.round(docX), 0, this.sourceWidth - 1);
      const centerY = clamp(Math.round(docY), 0, this.sourceHeight - 1);
      const startX = centerX - LOUPE_HALF;
      const startY = centerY - LOUPE_HALF;
      const sourceX = Math.max(0, startX);
      const sourceY = Math.max(0, startY);
      const copyWidth =
        Math.min(this.sourceWidth, startX + LOUPE_SIZE) - sourceX;
      const copyHeight =
        Math.min(this.sourceHeight, startY + LOUPE_SIZE) - sourceY;

      if (copyWidth > 0 && copyHeight > 0) {
        context.drawImage(
          source,
          sourceX,
          sourceY,
          copyWidth,
          copyHeight,
          sourceX - startX,
          sourceY - startY,
          copyWidth,
          copyHeight,
        );
      }
    }

    const read = context.getImageData(0, 0, LOUPE_SIZE, LOUPE_SIZE);
    this.loupeImage.data.set(read.data);
    return this.loupeImage;
  }

  /**
   * Draws the screen-space loupe onto the overlay canvas. The context must be
   * in CSS-pixel space.
   */
  drawLoupe(
    context: CanvasRenderingContext2D,
    screenX: number,
    screenY: number,
    docX: number,
    docY: number,
    sampled: SampledColor | null,
    currentHex: string,
    viewWidth: number,
    viewHeight: number,
  ): void {
    const radius = LOUPE_RADIUS;
    const minX = radius + LOUPE_MARGIN;
    const maxX = Math.max(minX, viewWidth - radius - LOUPE_MARGIN);
    const x = clamp(screenX, minX, maxX);

    let y = screenY - LOUPE_OFFSET;
    if (y - radius < LOUPE_MARGIN) y = screenY + LOUPE_OFFSET;
    y = clamp(y, minX, Math.max(minX, viewHeight - radius - LOUPE_MARGIN));

    const inner = radius - LOUPE_RING;
    this.getLoupePixels(docX, docY);

    context.save();

    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fillStyle = "rgba(18, 18, 18, 0.92)";
    context.fill();

    context.save();
    context.beginPath();
    context.arc(x, y, inner, 0, Math.PI * 2);
    context.clip();
    context.imageSmoothingEnabled = false;
    context.drawImage(this.loupeCanvas, x - inner, y - inner, inner * 2, inner * 2);
    context.restore();

    // 1px box on the center pixel of the 11x11 view.
    const cell = (inner * 2) / LOUPE_SIZE;
    const pixelX = x - inner + LOUPE_HALF * cell;
    const pixelY = y - inner + LOUPE_HALF * cell;
    context.lineWidth = 1;
    context.strokeStyle = "rgba(0, 0, 0, 0.75)";
    context.strokeRect(pixelX - 0.5, pixelY - 0.5, cell + 1, cell + 1);
    context.strokeStyle = "rgba(255, 255, 255, 0.95)";
    context.strokeRect(pixelX + 0.5, pixelY + 0.5, cell - 1, cell - 1);

    // Top half: sampled color. Bottom half: current brush color.
    const ringRadius = radius - LOUPE_RING / 2;
    context.lineWidth = LOUPE_RING;
    context.beginPath();
    context.arc(x, y, ringRadius, Math.PI, Math.PI * 2);
    context.strokeStyle = sampled
      ? `rgba(${sampled.r}, ${sampled.g}, ${sampled.b}, ${sampled.a / 255})`
      : "rgba(80, 80, 80, 0.9)";
    context.stroke();

    context.beginPath();
    context.arc(x, y, ringRadius, 0, Math.PI);
    context.strokeStyle = currentHex;
    context.stroke();

    context.lineWidth = 1;
    context.beginPath();
    context.arc(x, y, radius - 0.5, 0, Math.PI * 2);
    context.strokeStyle = "rgba(0, 0, 0, 0.75)";
    context.stroke();

    const label = sampled ? toHex(sampled.r, sampled.g, sampled.b) : "--";
    context.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    context.textAlign = "center";
    context.textBaseline = "middle";
    const textWidth = context.measureText(label).width;
    const labelWidth = textWidth + 14;
    const labelHeight = 18;

    // Keep the label outside the circle, and on screen when resize or rotation
    // changes the viewport.
    let labelY = y + radius + 5 + labelHeight / 2;
    if (labelY + labelHeight / 2 > viewHeight - 2) {
      labelY = y - radius - 5 - labelHeight / 2;
    }
    labelY = clamp(labelY, labelHeight / 2 + 2, viewHeight - labelHeight / 2 - 2);

    const labelLeft = clamp(
      x - labelWidth / 2,
      2,
      Math.max(2, viewWidth - labelWidth - 2),
    );
    const labelCenterX = labelLeft + labelWidth / 2;

    context.fillStyle = "rgba(10, 10, 10, 0.8)";
    context.fillRect(labelLeft, labelY - labelHeight / 2, labelWidth, labelHeight);
    context.fillStyle = "#f2f2f2";
    context.fillText(label, labelCenterX, labelY);

    context.restore();
  }
}
