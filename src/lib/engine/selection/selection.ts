import type { History, HistoryEntry, Rect } from "../history";

export type SelectMode = "replace" | "add" | "subtract" | "intersect";

/** Source for the magic wand: an active layer or a flattened composite. */
export type SelectionSource = OffscreenCanvas;

export interface SelectionBounds {
  x: number;
  y: number;
  /** Width in document pixels. */
  w: number;
  /** Height in document pixels. */
  h: number;
}

const EMPTY_OUTLINE = new Float32Array(0);
const OUTLINE_THRESHOLD = 127;
const OUTLINE_HALF_THRESHOLD = 127.5;
const OUTLINE_DOWNSAMPLE_LIMIT = 2048;
const FEATHER_MAX_DIMENSION = 1024;
const MAX_WAND_TOLERANCE = 255;

/**
 * Document-sized selection mask. Only the alpha channel is meaningful:
 * 0 = unselected, 255 = fully selected, in between = feathering.
 *
 * The mask is backed by an OffscreenCanvas so every operation can reuse the
 * browser's antialiasing and composite operators. Bounds and the marching
 * squares outline are cached and rebuilt only when the mask version changes.
 */
export class Selection {
  readonly width: number;
  readonly height: number;
  /** Tight box around pixels with alpha > 0, or null when nothing is selected. */
  bounds: SelectionBounds | null = null;
  /** Bumped on every mask change, including undo and redo. */
  version = 0;

  /**
   * The mask and scratch canvases are allocated on first use. Documents that
   * never use a selection avoid two document-sized canvases (a large share of
   * WebKit's per-page canvas memory budget on iPad).
   */
  private maskCanvas: OffscreenCanvas | null = null;
  private maskCtx: OffscreenCanvasRenderingContext2D | null = null;
  private tempCanvas: OffscreenCanvas | null = null;
  private tempCtx: OffscreenCanvasRenderingContext2D | null = null;

  private readonly onChange: () => void;
  private history: History | null = null;

  private outlineVersion = -1;
  private outline: Float32Array = EMPTY_OUTLINE;
  /** Region of the scratch canvas that may still hold drawn pixels. */
  private tempDirtyRect: Rect | null = null;

  private wandBuffers: {
    visited: Uint8Array;
    mask: Uint8ClampedArray;
    words: Uint32Array;
    image: ImageData;
  } | null = null;
  private wandStack = new Int32Array(0);
  private wandTop = 0;
  private blurScratch: Float32Array | null = null;
  private filterSupport: boolean | null = null;
  private featherSource: OffscreenCanvas | null = null;
  private featherBlur: OffscreenCanvas | null = null;
  private featherOutput: ImageData | null = null;

  constructor(width: number, height: number, onChange: () => void = () => {}) {
    this.width = width;
    this.height = height;
    this.onChange = onChange;
  }

  get mask(): OffscreenCanvas {
    this.ensureMask();
    return this.maskCanvas as OffscreenCanvas;
  }

  private get maskContext(): OffscreenCanvasRenderingContext2D {
    this.ensureMask();
    return this.maskCtx as OffscreenCanvasRenderingContext2D;
  }

  private get temp(): OffscreenCanvas {
    this.ensureTemp();
    return this.tempCanvas as OffscreenCanvas;
  }

  private get tempContext(): OffscreenCanvasRenderingContext2D {
    this.ensureTemp();
    return this.tempCtx as OffscreenCanvasRenderingContext2D;
  }

  private ensureMask(): void {
    if (this.maskCtx) return;
    const canvas = new OffscreenCanvas(this.width, this.height);
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Selection mask needs a 2D context.");
    }
    this.maskCanvas = canvas;
    this.maskCtx = context;
  }

  private ensureTemp(): void {
    if (this.tempCtx) return;
    const canvas = new OffscreenCanvas(this.width, this.height);
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Selection scratch mask needs a 2D context.");
    }
    this.tempCanvas = canvas;
    this.tempCtx = context;
  }

  attachHistory(history: History | null): void {
    this.history = history;
  }

  isEmpty(): boolean {
    return this.bounds === null;
  }

  /** Releases the canvases and buffers. Safe to call twice. */
  dispose(): void {
    this.history = null;
    this.bounds = null;
    this.outline = EMPTY_OUTLINE;
    this.outlineVersion = -1;
    this.wandBuffers = null;
    this.blurScratch = null;
    this.featherOutput = null;
    if (this.featherSource) {
      this.featherSource.width = 1;
      this.featherSource.height = 1;
      this.featherSource = null;
    }
    if (this.featherBlur) {
      this.featherBlur.width = 1;
      this.featherBlur.height = 1;
      this.featherBlur = null;
    }

    if (this.maskCanvas) {
      this.maskCanvas.width = 1;
      this.maskCanvas.height = 1;
    }
    this.maskCanvas = null;
    this.maskCtx = null;
    if (this.tempCanvas) {
      this.tempCanvas.width = 1;
      this.tempCanvas.height = 1;
    }
    this.tempCanvas = null;
    this.tempCtx = null;
    this.tempDirtyRect = null;
  }

  /**
   * Draws a white, antialiased shape onto the reusable scratch mask and
   * combines it with the selection.
   */
  applyShape(
    draw: (context: OffscreenCanvasRenderingContext2D) => void,
    mode: SelectMode = "replace",
    record = true,
    hint: SelectionBounds | null = null,
  ): boolean {
    const shapeBounds = this.drawShape(draw, hint);
    return this.combineShape(shapeBounds, mode, record);
  }

  selectAll(record = true): boolean {
    const beforeBounds = this.bounds;
    const captureBefore = record && this.history !== null;
    const before =
      beforeBounds && captureBefore
        ? this.readRegion(toRect(beforeBounds))
        : null;

    this.fillMaskWhite();
    const newBounds: SelectionBounds = {
      x: 0,
      y: 0,
      w: this.width,
      h: this.height,
    };
    this.bounds = newBounds;
    this.notify();

    if (record) {
      this.history?.push(
        new SelectionActionEntry(
          "Select All",
          before?.data.byteLength ?? 0,
          () => {
            this.clearMask();
            if (beforeBounds && before) {
              const rect = toRect(beforeBounds);
              this.maskContext.putImageData(before, rect.x, rect.y);
              this.bounds = beforeBounds;
              this.notify();
            } else {
              this.bounds = null;
              this.notify();
            }
          },
          () => {
            this.fillMaskWhite();
            this.bounds = { x: 0, y: 0, w: this.width, h: this.height };
            this.notify();
          },
        ),
      );
    }
    return true;
  }

  deselect(record = true): boolean {
    const oldBounds = this.bounds;
    if (!oldBounds) return false;

    const rect = toRect(oldBounds);
    const capture = record && this.history !== null;
    const before = capture ? this.readRegion(rect) : null;

    const context = this.maskContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    // The bounds are tight around alpha > 0, so the rest of the mask is empty.
    context.clearRect(rect.x, rect.y, rect.width, rect.height);
    context.restore();

    this.bounds = null;
    this.notify();
    if (before) {
      const after = this.readRegion(rect);
      this.record("Deselect", rect, before, after, oldBounds, null, record);
    }
    return true;
  }

  invert(record = true): boolean {
    const beforeBounds = this.bounds;
    const fullDocument =
      beforeBounds !== null &&
      beforeBounds.x === 0 &&
      beforeBounds.y === 0 &&
      beforeBounds.w === this.width &&
      beforeBounds.h === this.height;

    if (beforeBounds && !fullDocument) {
      // Outside the old bounds the mask is empty, so inversion turns the
      // whole document into the selection. Only the old bounds need reading
      // and inverting; filling white covers the rest.
      const rect = toRect(beforeBounds);
      const region = this.readRegion(rect);
      this.fillMaskWhite();
      const data = region.data;
      for (let i = 3; i < data.length; i += 4) {
        data[i] = 255 - data[i];
      }
      this.maskContext.putImageData(region, rect.x, rect.y);
      this.bounds = { x: 0, y: 0, w: this.width, h: this.height };
    } else {
      const image = this.maskContext.getImageData(
        0,
        0,
        this.width,
        this.height,
      );
      const data = image.data;
      for (let i = 3; i < data.length; i += 4) {
        data[i] = 255 - data[i];
      }
      this.maskContext.putImageData(image, 0, 0);
      this.bounds = fullDocument
        ? boundsFromImage(image, 0, 0)
        : { x: 0, y: 0, w: this.width, h: this.height };
    }

    this.notify();
    if (record) {
      this.history?.push(
        new SelectionActionEntry(
          "Invert Selection",
          0,
          () => this.invert(false),
          () => this.invert(false),
        ),
      );
    }
    return true;
  }

  /**
   * Blurs the mask edge. Uses the canvas blur filter when the platform
   * supports it, otherwise a separable two-pass box blur on the alpha channel.
   */
  feather(radiusPx: number, record = true): boolean {
    if (!Number.isFinite(radiusPx) || radiusPx <= 0) return false;
    const beforeBounds = this.bounds;
    if (!beforeBounds) return false;

    const radius = Math.min(500, radiusPx);
    const rect = featherRect(beforeBounds, radius, this.width, this.height);
    const before =
      record && this.history ? this.readRegion(rect) : null;
    const solid = before !== null && isSolidImage(before);
    const newBounds = this.applyFeather(
      radius,
      rect,
      beforeBounds,
      solid,
    );

    if (record && this.history && before) {
      this.history.push(
        new SelectionActionEntry(
          "Feather Selection",
          before.data.byteLength,
          () => {
            this.maskContext.putImageData(before, rect.x, rect.y);
            this.bounds = beforeBounds;
            this.notify();
          },
          () => {
            this.feather(radius, false);
          },
        ),
      );
    }
    return newBounds !== null;
  }

  /** Applies the blur and updates bounds without touching history. */
  private applyFeather(
    radius: number,
    rect: Rect,
    beforeBounds: SelectionBounds,
    solid: boolean,
  ): SelectionBounds | null {
    const fullDocument =
      beforeBounds.x === 0 &&
      beforeBounds.y === 0 &&
      beforeBounds.w === this.width &&
      beforeBounds.h === this.height;
    let newBounds: SelectionBounds | null;

    if (this.supportsFilter()) {
      const maxSide = Math.max(rect.width, rect.height);
      if (maxSide > FEATHER_MAX_DIMENSION) {
        // Large feathers are downsampled, blurred at scaled radius, then drawn
        // back up. This keeps radius work bounded on 4096 masks.
        const scale = FEATHER_MAX_DIMENSION / maxSide;
        const smallWidth = Math.max(1, Math.round(rect.width * scale));
        const smallHeight = Math.max(1, Math.round(rect.height * scale));
        const canvases = this.ensureFeatherCanvases(
          smallWidth,
          smallHeight,
        );

        if (canvases) {
          const { source, sourceContext, blurContext } = canvases;
          sourceContext.save();
          sourceContext.setTransform(1, 0, 0, 1, 0, 0);
          sourceContext.globalAlpha = 1;
          sourceContext.globalCompositeOperation = "source-over";
          sourceContext.filter = "none";
          sourceContext.clearRect(0, 0, smallWidth, smallHeight);
          sourceContext.imageSmoothingEnabled = true;
          sourceContext.imageSmoothingQuality = "high";
          sourceContext.drawImage(
            this.mask,
            rect.x,
            rect.y,
            rect.width,
            rect.height,
            0,
            0,
            smallWidth,
            smallHeight,
          );
          sourceContext.restore();

          blurContext.save();
          blurContext.setTransform(1, 0, 0, 1, 0, 0);
          blurContext.globalAlpha = 1;
          blurContext.globalCompositeOperation = "source-over";
          blurContext.clearRect(0, 0, smallWidth, smallHeight);
          blurContext.filter = `blur(${Math.max(
            0.5,
            radius * scale,
          )}px)`;
          blurContext.drawImage(source, 0, 0);
          blurContext.filter = "none";
          blurContext.restore();

          if (!fullDocument) {
            const small = blurContext.getImageData(
              0,
              0,
              smallWidth,
              smallHeight,
            );
            const smallBounds = boundsFromImage(small, 0, 0);
            newBounds = smallBounds
              ? mapFeatherBounds(
                  smallBounds,
                  rect,
                  smallWidth,
                  smallHeight,
                  this.width,
                  this.height,
                )
              : null;
            const full = this.featherOutputFor(rect.width, rect.height);
            scaleAlphaNearest(small, full);
            this.maskContext.putImageData(full, rect.x, rect.y);
          } else {
            newBounds = beforeBounds;
            const small = blurContext.getImageData(
              0,
              0,
              smallWidth,
              smallHeight,
            );
            const full = this.featherOutputFor(rect.width, rect.height);
            if (solid) {
              const band = Math.min(
                Math.floor(Math.min(rect.width, rect.height) / 2),
                Math.max(1, Math.ceil(radius * 3)),
              );
              fillFeatherBands(small, full, band);
              const context = this.maskContext;
              context.putImageData(
                full,
                rect.x,
                rect.y,
                0,
                0,
                band,
                rect.height,
              );
              context.putImageData(
                full,
                rect.x,
                rect.y,
                rect.width - band,
                0,
                band,
                rect.height,
              );
              context.putImageData(
                full,
                rect.x,
                rect.y,
                0,
                0,
                rect.width,
                band,
              );
              context.putImageData(
                full,
                rect.x,
                rect.y,
                0,
                rect.height - band,
                rect.width,
                band,
              );
            } else {
              scaleAlphaNearest(small, full);
              this.maskContext.putImageData(full, rect.x, rect.y);
            }
          }
        } else {
          const working = this.readRegion(rect);
          this.boxBlurAlpha(working, radius);
          this.maskContext.putImageData(working, rect.x, rect.y);
          newBounds = fullDocument
            ? beforeBounds
            : boundsFromImage(working, rect.x, rect.y);
        }
      } else {
        const tempContext = this.tempContext;
        tempContext.save();
        tempContext.setTransform(1, 0, 0, 1, 0, 0);
        tempContext.globalAlpha = 1;
        tempContext.globalCompositeOperation = "source-over";
        tempContext.clearRect(rect.x, rect.y, rect.width, rect.height);
        tempContext.filter = `blur(${radius}px)`;
        tempContext.drawImage(
          this.mask,
          rect.x,
          rect.y,
          rect.width,
          rect.height,
          rect.x,
          rect.y,
          rect.width,
          rect.height,
        );
        tempContext.filter = "none";
        const after = tempContext.getImageData(
          rect.x,
          rect.y,
          rect.width,
          rect.height,
        );
        tempContext.restore();
        this.maskContext.putImageData(after, rect.x, rect.y);
        newBounds = fullDocument
          ? beforeBounds
          : boundsFromImage(after, rect.x, rect.y);
      }
    } else {
      const working = this.readRegion(rect);
      this.boxBlurAlpha(working, radius);
      this.maskContext.putImageData(working, rect.x, rect.y);
      newBounds = fullDocument
        ? beforeBounds
        : boundsFromImage(working, rect.x, rect.y);
    }

    this.bounds = newBounds;
    this.notify();
    return newBounds;
  }

  /**
   * Mirrors the mask. Used by Document.flipDocument so selection and pixels
   * stay aligned; the flip is its own inverse.
   */
  flip(axis: "h" | "v", record = true): boolean {
    if (this.isEmpty()) return false;

    const rect: Rect = {
      x: 0,
      y: 0,
      width: this.width,
      height: this.height,
    };
    const beforeBounds = this.bounds;
    const before = record ? this.readRegion(rect) : null;

    const tempContext = this.tempContext;
    tempContext.save();
    tempContext.setTransform(1, 0, 0, 1, 0, 0);
    tempContext.globalAlpha = 1;
    tempContext.globalCompositeOperation = "source-over";
    tempContext.filter = "none";
    tempContext.imageSmoothingEnabled = false;
    tempContext.clearRect(0, 0, this.width, this.height);
    if (axis === "h") {
      tempContext.translate(this.width, 0);
      tempContext.scale(-1, 1);
    } else {
      tempContext.translate(0, this.height);
      tempContext.scale(1, -1);
    }
    tempContext.drawImage(this.mask, 0, 0);
    tempContext.restore();

    const context = this.maskContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.clearRect(0, 0, this.width, this.height);
    context.drawImage(this.temp, 0, 0);
    context.restore();

    const after = record ? this.readRegion(rect) : null;
    let newBounds: SelectionBounds | null;
    if (beforeBounds && after === null) {
      // Flipping is an exact pixel mirror, so the bounds mirror exactly.
      newBounds =
        axis === "h"
          ? {
              x: this.width - beforeBounds.x - beforeBounds.w,
              y: beforeBounds.y,
              w: beforeBounds.w,
              h: beforeBounds.h,
            }
          : {
              x: beforeBounds.x,
              y: this.height - beforeBounds.y - beforeBounds.h,
              w: beforeBounds.w,
              h: beforeBounds.h,
            };
    } else {
      newBounds = after ? boundsFromImage(after, 0, 0) : beforeBounds;
    }
    this.bounds = newBounds;
    this.notify();
    if (record && before && after) {
      this.record(
        "Flip Selection",
        rect,
        before,
        after,
        beforeBounds,
        newBounds,
        true,
      );
    }
    return true;
  }

  /**
   * Magic wand. Reads the source into a pixel copy, compares colors by the
   * largest channel difference (alpha included), then combines the result
   * mask exactly like applyShape.
   */
  floodSelect(
    source: SelectionSource,
    x: number,
    y: number,
    tolerance: number,
    contiguous: boolean,
    mode: SelectMode = "replace",
    record = true,
  ): boolean {
    if (source.width !== this.width || source.height !== this.height) {
      return false;
    }

    const seedX = Math.trunc(x);
    const seedY = Math.trunc(y);
    if (seedX < 0 || seedY < 0 || seedX >= this.width || seedY >= this.height) {
      return false;
    }

    const sourceContext = source.getContext("2d");
    if (!sourceContext) return false;

    const data = sourceContext.getImageData(
      0,
      0,
      this.width,
      this.height,
    ).data;
    const buffers = this.ensureWandBuffers();
    const result = buffers.mask;
    const resultWords = buffers.words;
    const visited = buffers.visited;

    result.fill(0);
    visited.fill(0);

    const seedIndex = (seedY * this.width + seedX) * 4;
    const seedR = data[seedIndex];
    const seedG = data[seedIndex + 1];
    const seedB = data[seedIndex + 2];
    const seedA = data[seedIndex + 3];
    const limit =
      tolerance < 0
        ? 0
        : tolerance > MAX_WAND_TOLERANCE
          ? MAX_WAND_TOLERANCE
          : Math.floor(tolerance);

    const width = this.width;
    const height = this.height;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;

    const matches = (sampleX: number, sampleY: number): boolean => {
      const index = (sampleY * width + sampleX) * 4;
      const deltaR = Math.abs(data[index] - seedR);
      const deltaG = Math.abs(data[index + 1] - seedG);
      const deltaB = Math.abs(data[index + 2] - seedB);
      const deltaA = Math.abs(data[index + 3] - seedA);
      return (
        deltaR <= limit &&
        deltaG <= limit &&
        deltaB <= limit &&
        deltaA <= limit
      );
    };

    if (!contiguous) {
      for (let row = 0; row < height; row++) {
        const rowBase = row * width;
        let dataIndex = rowBase * 4;
        let rowMin = -1;
        let rowMax = -1;
        for (let column = 0; column < width; column++) {
          if (
            Math.abs(data[dataIndex] - seedR) <= limit &&
            Math.abs(data[dataIndex + 1] - seedG) <= limit &&
            Math.abs(data[dataIndex + 2] - seedB) <= limit &&
            Math.abs(data[dataIndex + 3] - seedA) <= limit
          ) {
            resultWords[rowBase + column] = 0xffffffff;
            if (rowMin < 0) rowMin = column;
            rowMax = column;
          }
          dataIndex += 4;
        }
        if (rowMin < 0) continue;
        if (rowMin < minX) minX = rowMin;
        if (rowMax > maxX) maxX = rowMax;
        if (row < minY) minY = row;
        maxY = row;
      }
    } else {
      const queueRow = (row: number, left: number, right: number): void => {
        if (row < 0 || row >= height) return;

        let inRun = false;
        for (let column = left; column <= right; column++) {
          const index = row * width + column;
          if (!inRun && visited[index] === 0 && matches(column, row)) {
            this.pushWandSpan(column, row);
            inRun = true;
          } else if (visited[index] !== 0 || !matches(column, row)) {
            inRun = false;
          }
        }
      };

      this.wandTop = 0;
      this.pushWandSpan(seedX, seedY);

      while (this.wandTop > 0) {
        const spanY = this.wandStack[--this.wandTop];
        const spanX = this.wandStack[--this.wandTop];
        if (visited[spanY * width + spanX] !== 0) continue;

        let left = spanX;
        while (
          left > 0 &&
          visited[spanY * width + left - 1] === 0 &&
          matches(left - 1, spanY)
        ) {
          left--;
        }

        let right = spanX;
        while (
          right < width - 1 &&
          visited[spanY * width + right + 1] === 0 &&
          matches(right + 1, spanY)
        ) {
          right++;
        }

        const rowBase = spanY * width;
        for (let column = left; column <= right; column++) {
          visited[rowBase + column] = 1;
          resultWords[rowBase + column] = 0xffffffff;
        }
        if (left < minX) minX = left;
        if (right > maxX) maxX = right;
        if (spanY < minY) minY = spanY;
        if (spanY > maxY) maxY = spanY;

        queueRow(spanY - 1, left, right);
        queueRow(spanY + 1, left, right);
      }
    }

    if (maxX < 0) return false;

    const shapeBounds: SelectionBounds = {
      x: minX,
      y: minY,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
    };

    // Only copy the touched region back into the scratch shape canvas.
    this.clearTempRegion();
    this.tempContext.putImageData(
      buffers.image,
      0,
      0,
      shapeBounds.x,
      shapeBounds.y,
      shapeBounds.w,
      shapeBounds.h,
    );
    this.tempDirtyRect = toRect(shapeBounds);
    return this.combineShape(shapeBounds, mode, record);
  }

  /**
   * Marching-squares outline in document coordinates as
   * (x1, y1, x2, y2) line segments. Cached until the mask version changes.
   */
  getOutline(): Float32Array {
    if (this.outlineVersion === this.version) return this.outline;

    this.outlineVersion = this.version;
    this.outline = this.computeOutline();
    return this.outline;
  }

  /**
   * Replaces the whole mask from another document-sized canvas, bumps the
   * version, and updates bounds. Used by transform commit, which pushes the
   * combined layer/mask history entry itself.
   */
  replaceMask(
    source: OffscreenCanvas,
    bounds?: SelectionBounds | null,
  ): void {
    const context = this.maskContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.clearRect(0, 0, this.width, this.height);
    context.drawImage(source, 0, 0);
    context.restore();

    this.bounds = bounds !== undefined ? bounds : scanMaskBounds(source);
    this.notify();
  }

  /** Restores one history region. Internal to SelectionEntry. */
  restoreRegion(
    image: ImageData,
    rect: Rect,
    bounds: SelectionBounds | null,
  ): void {
    this.maskContext.putImageData(image, rect.x, rect.y);
    this.bounds = bounds;
    this.notify();
  }

  private drawShape(
    draw: (context: OffscreenCanvasRenderingContext2D) => void,
    hint: SelectionBounds | null = null,
  ): SelectionBounds | null {
    const context = this.tempContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    if (this.tempDirtyRect) {
      context.clearRect(
        this.tempDirtyRect.x,
        this.tempDirtyRect.y,
        this.tempDirtyRect.width,
        this.tempDirtyRect.height,
      );
    }
    context.fillStyle = "#ffffff";
    context.strokeStyle = "#ffffff";
    draw(context);
    context.restore();

    let scanX = 0;
    let scanY = 0;
    let scanWidth = this.width;
    let scanHeight = this.height;
    if (hint) {
      // Callers know the geometric bounds; scan a small padded region around
      // them instead of the whole document, covering antialiased edges.
      const pad = 2;
      const left = Math.max(0, Math.floor(hint.x) - pad);
      const top = Math.max(0, Math.floor(hint.y) - pad);
      const right = Math.min(this.width, Math.ceil(hint.x + hint.w) + pad);
      const bottom = Math.min(this.height, Math.ceil(hint.y + hint.h) + pad);
      if (right <= left || bottom <= top) {
        this.tempDirtyRect = null;
        return null;
      }
      scanX = left;
      scanY = top;
      scanWidth = right - left;
      scanHeight = bottom - top;
    }

    const image = context.getImageData(scanX, scanY, scanWidth, scanHeight);
    const bounds = boundsFromImage(image, scanX, scanY);
    this.tempDirtyRect = bounds ? toRect(bounds) : null;
    return bounds;
  }

  /**
   * Combines the scratch shape into the mask, snapshots the union of the old
   * and new bounds, then rescans that same region for the new bounds.
   */
  private combineShape(
    shapeBounds: SelectionBounds | null,
    mode: SelectMode,
    record: boolean,
  ): boolean {
    const oldBounds = this.bounds;

    if (!shapeBounds) {
      // An empty replace/intersect clears the selection; add/subtract are
      // no-ops.
      if (!oldBounds) return false;
      if (mode === "add" || mode === "subtract") return false;
    } else if (!oldBounds && (mode === "intersect" || mode === "subtract")) {
      return false;
    }

    const region =
      shapeBounds && oldBounds
        ? toRect(unionBounds(oldBounds, shapeBounds))
        : toRect(shapeBounds ?? (oldBounds as SelectionBounds));

    const captureBefore = record && this.history !== null;
    const before = captureBefore ? this.readRegion(region) : null;
    this.combine(mode, region, shapeBounds);
    const after = this.readRegion(region);
    const newBounds = boundsFromImage(after, region.x, region.y);

    this.bounds = newBounds;
    this.notify();
    if (before) {
      this.record(
        modeLabel(mode),
        region,
        before,
        after,
        oldBounds,
        newBounds,
        record,
      );
    }
    return true;
  }

  private combine(
    mode: SelectMode,
    region: Rect,
    shapeBounds: SelectionBounds | null,
  ): void {
    const context = this.maskContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.filter = "none";
    context.beginPath();
    context.rect(region.x, region.y, region.width, region.height);
    context.clip();

    if (mode === "replace" || (mode === "intersect" && !shapeBounds)) {
      context.globalCompositeOperation = "source-over";
      context.clearRect(region.x, region.y, region.width, region.height);
    } else if (mode === "intersect") {
      context.globalCompositeOperation = "destination-in";
    } else if (mode === "subtract") {
      context.globalCompositeOperation = "destination-out";
    } else {
      context.globalCompositeOperation = "source-over";
    }

    if (shapeBounds) {
      context.drawImage(
        this.temp,
        shapeBounds.x,
        shapeBounds.y,
        shapeBounds.w,
        shapeBounds.h,
        shapeBounds.x,
        shapeBounds.y,
        shapeBounds.w,
        shapeBounds.h,
      );
    }
    context.restore();
  }

  private fillMaskWhite(): void {
    const context = this.maskContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, this.width, this.height);
    context.restore();
  }

  private clearMask(): void {
    const context = this.maskContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.clearRect(0, 0, this.width, this.height);
    context.restore();
  }

  private readRegion(rect: Rect): ImageData {
    return this.maskContext.getImageData(
      rect.x,
      rect.y,
      rect.width,
      rect.height,
    );
  }

  /** Clears pixels left in the scratch shape canvas by earlier operations. */
  private clearTempRegion(): void {
    const rect = this.tempDirtyRect;
    if (!rect) return;
    const context = this.tempContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.clearRect(rect.x, rect.y, rect.width, rect.height);
    context.restore();
    this.tempDirtyRect = null;
  }

  private notify(): void {
    this.version++;
    this.outlineVersion = -1;
    this.outline = EMPTY_OUTLINE;
    this.onChange();
  }

  private record(
    label: string,
    rect: Rect,
    before: ImageData,
    after: ImageData,
    beforeBounds: SelectionBounds | null,
    afterBounds: SelectionBounds | null,
    enabled: boolean,
  ): void {
    if (!enabled) return;
    this.history?.push(
      new SelectionEntry(
        this,
        label,
        rect,
        before,
        after,
        beforeBounds,
        afterBounds,
      ),
    );
  }

  private ensureWandBuffers(): {
    visited: Uint8Array;
    mask: Uint8ClampedArray;
    words: Uint32Array;
    image: ImageData;
  } {
    const pixels = this.width * this.height;
    if (!this.wandBuffers || this.wandBuffers.visited.length !== pixels) {
      const mask = new Uint8ClampedArray(pixels * 4);
      this.wandBuffers = {
        visited: new Uint8Array(pixels),
        mask,
        words: new Uint32Array(mask.buffer),
        image: new ImageData(mask, this.width, this.height),
      };
    }
    return this.wandBuffers;
  }

  private pushWandSpan(x: number, y: number): void {
    if (this.wandTop + 2 > this.wandStack.length) {
      const next = new Int32Array(Math.max(16, this.wandStack.length * 2));
      next.set(this.wandStack);
      this.wandStack = next;
    }
    this.wandStack[this.wandTop++] = x;
    this.wandStack[this.wandTop++] = y;
  }

  private featherOutputFor(width: number, height: number): ImageData {
    if (
      !this.featherOutput ||
      this.featherOutput.width !== width ||
      this.featherOutput.height !== height
    ) {
      this.featherOutput = this.maskContext.createImageData(width, height);
    }
    return this.featherOutput;
  }

  private ensureFeatherCanvases(
    width: number,
    height: number,
  ):
    | {
        source: OffscreenCanvas;
        sourceContext: OffscreenCanvasRenderingContext2D;
        blur: OffscreenCanvas;
        blurContext: OffscreenCanvasRenderingContext2D;
      }
    | null {
    if (
      !this.featherSource ||
      this.featherSource.width !== width ||
      this.featherSource.height !== height
    ) {
      if (this.featherSource) {
        this.featherSource.width = 1;
        this.featherSource.height = 1;
      }
      this.featherSource = new OffscreenCanvas(width, height);
    }
    if (
      !this.featherBlur ||
      this.featherBlur.width !== width ||
      this.featherBlur.height !== height
    ) {
      if (this.featherBlur) {
        this.featherBlur.width = 1;
        this.featherBlur.height = 1;
      }
      this.featherBlur = new OffscreenCanvas(width, height);
    }

    const sourceContext = this.featherSource.getContext("2d");
    const blurContext = this.featherBlur.getContext("2d");
    if (!sourceContext || !blurContext) return null;

    return {
      source: this.featherSource,
      sourceContext,
      blur: this.featherBlur,
      blurContext,
    };
  }

  private supportsFilter(): boolean {
    if (this.filterSupport !== null) return this.filterSupport;

    // A property check is not enough: some engines accept the assignment but
    // ignore the filter. Draw a single pixel through a blur and look for
    // spread into its neighbour.
    const probe = new OffscreenCanvas(3, 3);
    const probeContext = probe.getContext("2d");
    if (!probeContext) {
      this.filterSupport = false;
      return false;
    }

    probeContext.fillStyle = "#ffffff";
    probeContext.fillRect(1, 1, 1, 1);

    const context = this.tempContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.clearRect(0, 0, 3, 3);
    context.filter = "blur(1px)";
    context.drawImage(probe, 0, 0);
    context.filter = "none";
    context.restore();

    const alpha = context.getImageData(0, 0, 3, 3).data[3];
    context.clearRect(0, 0, this.width, this.height);
    this.filterSupport = alpha > 0;
    return this.filterSupport;
  }

  private boxBlurAlpha(image: ImageData, radiusPx: number): void {
    const width = image.width;
    const height = image.height;
    const data = image.data;
    const radius = Math.max(1, Math.round(radiusPx));

    const pixels = width * height;
    if (!this.blurScratch || this.blurScratch.length !== pixels) {
      this.blurScratch = new Float32Array(pixels);
    }
    const scratch = this.blurScratch;

    for (let row = 0; row < height; row++) {
      const base = row * width;
      let sum = 0;
      for (let i = 0; i <= radius && i < width; i++) {
        sum += data[(base + i) * 4 + 3];
      }
      for (let column = 0; column < width; column++) {
        const start = column - radius;
        const end = column + radius;
        const count = Math.min(width - 1, end) - Math.max(0, start) + 1;
        scratch[base + column] = sum / count;

        const add = column + radius + 1;
        if (add < width) sum += data[(base + add) * 4 + 3];
        const remove = column - radius;
        if (remove >= 0) sum -= data[(base + remove) * 4 + 3];
      }
    }

    for (let column = 0; column < width; column++) {
      let sum = 0;
      for (let i = 0; i <= radius && i < height; i++) {
        sum += scratch[i * width + column];
      }
      for (let row = 0; row < height; row++) {
        const start = row - radius;
        const end = row + radius;
        const count = Math.min(height - 1, end) - Math.max(0, start) + 1;
        const index = (row * width + column) * 4;
        const alpha = clampByte(sum / count);
        data[index] = 255;
        data[index + 1] = 255;
        data[index + 2] = 255;
        data[index + 3] = alpha;

        const add = row + radius + 1;
        if (add < height) sum += scratch[add * width + column];
        const remove = row - radius;
        if (remove >= 0) sum -= scratch[remove * width + column];
      }
    }

    // Keep RGB consistently white so later blurs and composites only vary
    // alpha, as the selection contract promises.
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
    }
  }

  private computeOutline(): Float32Array {
    const bounds = this.bounds;
    if (!bounds) return EMPTY_OUTLINE;

    const large =
      bounds.w > OUTLINE_DOWNSAMPLE_LIMIT ||
      bounds.h > OUTLINE_DOWNSAMPLE_LIMIT;

    if (!large) {
      // One transparent sample on each side of the bounds so the outer edge
      // of a solid selection still produces contour segments.
      const originX = bounds.x - 1;
      const originY = bounds.y - 1;
      const gridWidth = bounds.w + 2;
      const gridHeight = bounds.h + 2;
      const grid = new Uint8ClampedArray(gridWidth * gridHeight);

      const readX = Math.max(0, originX);
      const readY = Math.max(0, originY);
      const readWidth = Math.min(this.width, originX + gridWidth) - readX;
      const readHeight =
        Math.min(this.height, originY + gridHeight) - readY;

      if (readWidth > 0 && readHeight > 0) {
        const image = this.maskContext.getImageData(
          readX,
          readY,
          readWidth,
          readHeight,
        );
        copyAlphaInto(
          image.data,
          readWidth,
          readHeight,
          0,
          0,
          grid,
          gridWidth,
          gridHeight,
          readX - originX,
          readY - originY,
        );
      }

      return traceAlphaGrid(
        grid,
        gridWidth,
        gridHeight,
        originX,
        originY,
        1,
        1,
      );
    }

    // Large regions trace at half resolution, then scale the segments back.
    const downWidth = Math.max(1, Math.ceil(this.width / 2));
    const downHeight = Math.max(1, Math.ceil(this.height / 2));
    const context = this.tempContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.clearRect(0, 0, downWidth, downHeight);
    context.imageSmoothingEnabled = true;
    context.drawImage(this.mask, 0, 0, downWidth, downHeight);
    context.restore();
    const downsampled = context.getImageData(
      0,
      0,
      downWidth,
      downHeight,
    ).data;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, downWidth, downHeight);
    context.restore();

    const gridOriginX = Math.floor((bounds.x - 2) / 2);
    const gridOriginY = Math.floor((bounds.y - 2) / 2);
    const gridWidth = Math.ceil((bounds.w + 4) / 2);
    const gridHeight = Math.ceil((bounds.h + 4) / 2);
    const grid = new Uint8ClampedArray(gridWidth * gridHeight);

    const readX = Math.max(0, gridOriginX);
    const readY = Math.max(0, gridOriginY);
    const readWidth = Math.min(downWidth, gridOriginX + gridWidth) - readX;
    const readHeight =
      Math.min(downHeight, gridOriginY + gridHeight) - readY;

    if (readWidth > 0 && readHeight > 0) {
      copyAlphaInto(
        downsampled,
        downWidth,
        downHeight,
        readX,
        readY,
        grid,
        gridWidth,
        gridHeight,
        readX - gridOriginX,
        readY - gridOriginY,
      );
    }

    return traceAlphaGrid(
      grid,
      gridWidth,
      gridHeight,
      gridOriginX * 2,
      gridOriginY * 2,
      2,
      2,
    );
  }
}

class SelectionActionEntry implements HistoryEntry {
  readonly label: string;
  readonly bytes: number;
  private readonly undoAction: () => void;
  private readonly redoAction: () => void;

  constructor(
    label: string,
    bytes: number,
    undoAction: () => void,
    redoAction: () => void,
  ) {
    this.label = label;
    this.bytes = bytes;
    this.undoAction = undoAction;
    this.redoAction = redoAction;
  }

  undo(): void {
    this.undoAction();
  }

  redo(): void {
    this.redoAction();
  }
}

class SelectionEntry implements HistoryEntry {
  readonly label: string;
  readonly bytes: number;
  private readonly selection: Selection;
  private readonly rect: Rect;
  private readonly before: ImageData;
  private readonly after: ImageData;
  private readonly beforeBounds: SelectionBounds | null;
  private readonly afterBounds: SelectionBounds | null;

  constructor(
    selection: Selection,
    label: string,
    rect: Rect,
    before: ImageData,
    after: ImageData,
    beforeBounds: SelectionBounds | null,
    afterBounds: SelectionBounds | null,
  ) {
    this.selection = selection;
    this.label = label;
    this.rect = rect;
    this.before = before;
    this.after = after;
    this.beforeBounds = beforeBounds;
    this.afterBounds = afterBounds;
    this.bytes = before.data.byteLength + after.data.byteLength;
  }

  undo(): void {
    this.selection.restoreRegion(this.before, this.rect, this.beforeBounds);
  }

  redo(): void {
    this.selection.restoreRegion(this.after, this.rect, this.afterBounds);
  }
}

function modeLabel(mode: SelectMode): string {
  if (mode === "add") return "Add to Selection";
  if (mode === "subtract") return "Subtract from Selection";
  if (mode === "intersect") return "Intersect Selection";
  return "Select";
}

function toRect(bounds: SelectionBounds): Rect {
  return {
    x: bounds.x,
    y: bounds.y,
    width: bounds.w,
    height: bounds.h,
  };
}

function unionBounds(
  a: SelectionBounds,
  b: SelectionBounds,
): SelectionBounds {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.w, b.x + b.w);
  const bottom = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: right - x, h: bottom - y };
}

function featherRect(
  bounds: SelectionBounds,
  radius: number,
  width: number,
  height: number,
): Rect {
  const spread = Math.max(1, Math.ceil(radius * 3));
  const left = Math.max(0, bounds.x - spread);
  const top = Math.max(0, bounds.y - spread);
  const right = Math.min(width, bounds.x + bounds.w + spread);
  const bottom = Math.min(height, bounds.y + bounds.h + spread);
  return {
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

/** True when every pixel is fully opaque (full-document selection). */
function isSolidImage(image: ImageData): boolean {
  const words = new Uint32Array(
    image.data.buffer,
    image.data.byteOffset,
    image.width * image.height,
  );
  for (let i = 0; i < words.length; i++) {
    if (words[i] < 0xff000000) return false;
  }
  return true;
}

/** Fills only the four border bands of a full-document feather output. */
function fillFeatherBands(
  source: ImageData,
  target: ImageData,
  band: number,
): void {
  const sourceWidth = source.width;
  const sourceHeight = source.height;
  const targetWidth = target.width;
  const targetHeight = target.height;
  const src = source.data;
  const dst = target.data;

  const xMap = new Int32Array(targetWidth);
  for (let x = 0; x < targetWidth; x++) {
    xMap[x] =
      Math.min(
        sourceWidth - 1,
        Math.floor((x * sourceWidth) / targetWidth),
      ) * 4;
  }

  const fillRow = (y: number, startX: number, endX: number): void => {
    const sourceY = Math.min(
      sourceHeight - 1,
      Math.floor((y * sourceHeight) / targetHeight),
    );
    const sourceRow = sourceY * sourceWidth * 4;
    let destIndex = (y * targetWidth + startX) * 4;
    for (let x = startX; x < endX; x++) {
      const alpha = src[sourceRow + xMap[x] + 3];
      dst[destIndex] = 255;
      dst[destIndex + 1] = 255;
      dst[destIndex + 2] = 255;
      dst[destIndex + 3] = alpha;
      destIndex += 4;
    }
  };

  for (let y = 0; y < targetHeight; y++) {
    fillRow(y, 0, band);
    fillRow(y, targetWidth - band, targetWidth);
  }
  for (let y = 0; y < band; y++) {
    fillRow(y, 0, targetWidth);
  }
  for (let y = targetHeight - band; y < targetHeight; y++) {
    fillRow(y, 0, targetWidth);
  }
}

/** Nearest-neighbour alpha upscale; RGB is forced white for the mask contract. */
function scaleAlphaNearest(source: ImageData, target: ImageData): void {
  const sourceWidth = source.width;
  const sourceHeight = source.height;
  const targetWidth = target.width;
  const targetHeight = target.height;
  const src = source.data;
  const dst = target.data;

  const xMap = new Int32Array(targetWidth);
  for (let x = 0; x < targetWidth; x++) {
    const sourceX = Math.min(
      sourceWidth - 1,
      Math.floor((x * sourceWidth) / targetWidth),
    );
    xMap[x] = sourceX * 4;
  }

  for (let y = 0; y < targetHeight; y++) {
    const sourceY = Math.min(
      sourceHeight - 1,
      Math.floor((y * sourceHeight) / targetHeight),
    );
    const sourceRow = sourceY * sourceWidth * 4;
    let destIndex = y * targetWidth * 4;
    for (let x = 0; x < targetWidth; x++) {
      const alpha = src[sourceRow + xMap[x] + 3];
      dst[destIndex] = 255;
      dst[destIndex + 1] = 255;
      dst[destIndex + 2] = 255;
      dst[destIndex + 3] = alpha;
      destIndex += 4;
    }
  }
}

function mapFeatherBounds(
  small: SelectionBounds,
  rect: Rect,
  smallWidth: number,
  smallHeight: number,
  width: number,
  height: number,
): SelectionBounds {
  const scaleX = rect.width / smallWidth;
  const scaleY = rect.height / smallHeight;
  let left = rect.x + Math.floor(small.x * scaleX);
  let top = rect.y + Math.floor(small.y * scaleY);
  let right = rect.x + Math.ceil((small.x + small.w) * scaleX);
  let bottom = rect.y + Math.ceil((small.y + small.h) * scaleY);

  left = Math.max(0, Math.min(width - 1, left));
  top = Math.max(0, Math.min(height - 1, top));
  right = Math.max(left + 1, Math.min(width, right));
  bottom = Math.max(top + 1, Math.min(height, bottom));

  return {
    x: left,
    y: top,
    w: right - left,
    h: bottom - top,
  };
}

/** Bounds of alpha > 0 in a document-sized mask canvas. */
export function scanMaskBounds(
  canvas: OffscreenCanvas,
  hint: { x: number; y: number; w: number; h: number } | null = null,
): SelectionBounds | null {
  const context = canvas.getContext("2d");
  if (!context) return null;

  let x = 0;
  let y = 0;
  let width = canvas.width;
  let height = canvas.height;
  if (hint) {
    const pad = 2;
    const left = Math.max(0, Math.floor(hint.x) - pad);
    const top = Math.max(0, Math.floor(hint.y) - pad);
    const right = Math.min(canvas.width, Math.ceil(hint.x + hint.w) + pad);
    const bottom = Math.min(canvas.height, Math.ceil(hint.y + hint.h) + pad);
    if (right <= left || bottom <= top) return null;
    x = left;
    y = top;
    width = right - left;
    height = bottom - top;
  }

  const image = context.getImageData(x, y, width, height);
  return boundsFromImage(image, x, y);
}

function boundsFromImage(
  image: ImageData,
  originX: number,
  originY: number,
): SelectionBounds | null {
  const width = image.width;
  const height = image.height;
  const data = image.data;
  // Alpha lives in the high byte of each little-endian RGBA word. Scanning
  // 32-bit words is markedly faster than four-byte indexing for 4096 masks.
  const words = new Uint32Array(
    data.buffer,
    data.byteOffset,
    width * height,
  );

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    // Only the first and last non-empty columns matter per row, so scan in
    // from both edges and skip the interior entirely.
    let left = 0;
    while (left < width && words[row + left] >>> 24 === 0) left++;
    if (left === width) continue;
    let right = width - 1;
    while (right > left && words[row + right] >>> 24 === 0) right--;
    if (left < minX) minX = left;
    if (right > maxX) maxX = right;
    if (y < minY) minY = y;
    maxY = y;
  }

  if (maxX < 0) return null;
  return {
    x: originX + minX,
    y: originY + minY,
    w: maxX - minX + 1,
    h: maxY - minY + 1,
  };
}

function copyAlphaInto(
  source: Uint8ClampedArray,
  sourceWidth: number,
  sourceHeight: number,
  sourceX: number,
  sourceY: number,
  grid: Uint8ClampedArray,
  gridWidth: number,
  gridHeight: number,
  destX: number,
  destY: number,
): void {
  const width = Math.min(sourceWidth - sourceX, gridWidth - destX);
  const height = Math.min(sourceHeight - sourceY, gridHeight - destY);
  if (width <= 0 || height <= 0) return;

  for (let y = 0; y < height; y++) {
    const sourceBase = ((sourceY + y) * sourceWidth + sourceX) * 4 + 3;
    const destBase = (destY + y) * gridWidth + destX;
    for (let x = 0; x < width; x++) {
      grid[destBase + x] = source[sourceBase + x * 4];
    }
  }
}

/**
 * Marching-squares pass over the mask alpha. Each cell contributes the line
 * segments where the contour enters and leaves it; adjacent cells share
 * endpoints, so the result renders as closed contours.
 */
function traceAlphaGrid(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  originX: number,
  originY: number,
  scaleX: number,
  scaleY: number,
): Float32Array {
  if (width < 2 || height < 2) return EMPTY_OUTLINE;

  let segments = new Float32Array(256);
  let length = 0;
  const push = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
  ): void => {
    if (length + 4 > segments.length) {
      const next = new Float32Array(segments.length * 2);
      next.set(segments);
      segments = next;
    }
    segments[length++] = originX + (x1 + 0.5) * scaleX;
    segments[length++] = originY + (y1 + 0.5) * scaleY;
    segments[length++] = originX + (x2 + 0.5) * scaleX;
    segments[length++] = originY + (y2 + 0.5) * scaleY;
  };

  const alphaAt = (x: number, y: number): number => data[y * width + x];
  const crossing = (a: number, b: number): number => {
    const delta = b - a;
    if (delta === 0) return 0.5;
    const mu = (OUTLINE_HALF_THRESHOLD - a) / delta;
    return mu < 0 ? 0 : mu > 1 ? 1 : mu;
  };

  for (let y = 0; y < height - 1; y++) {
    for (let x = 0; x < width - 1; x++) {
      const a = alphaAt(x, y);
      const b = alphaAt(x + 1, y);
      const c = alphaAt(x + 1, y + 1);
      const d = alphaAt(x, y + 1);

      const topOn = a > OUTLINE_THRESHOLD;
      const rightOn = b > OUTLINE_THRESHOLD;
      const bottomOn = d > OUTLINE_THRESHOLD;
      const cornerOn = c > OUTLINE_THRESHOLD;

      const caseIndex =
        (topOn ? 1 : 0) |
        (rightOn ? 2 : 0) |
        (cornerOn ? 4 : 0) |
        (bottomOn ? 8 : 0);
      if (caseIndex === 0 || caseIndex === 15) continue;

      const topX = x + crossing(a, b);
      const rightY = y + crossing(b, c);
      const bottomX = x + crossing(d, c);
      const leftY = y + crossing(a, d);

      switch (caseIndex) {
        case 1:
        case 14:
          push(x, leftY, topX, y);
          break;
        case 2:
        case 13:
          push(topX, y, x + 1, rightY);
          break;
        case 3:
        case 12:
          push(x, leftY, x + 1, rightY);
          break;
        case 4:
        case 11:
          push(x + 1, rightY, bottomX, y + 1);
          break;
        case 6:
        case 9:
          push(topX, y, bottomX, y + 1);
          break;
        case 7:
        case 8:
          push(x, leftY, bottomX, y + 1);
          break;
        case 5: {
          const center = (a + b + c + d) * 0.25;
          if (center > OUTLINE_THRESHOLD) {
            push(topX, y, x + 1, rightY);
            push(x, leftY, bottomX, y + 1);
          } else {
            push(x, leftY, topX, y);
            push(x + 1, rightY, bottomX, y + 1);
          }
          break;
        }
        case 10: {
          const center = (a + b + c + d) * 0.25;
          if (center > OUTLINE_THRESHOLD) {
            push(x, leftY, topX, y);
            push(x + 1, rightY, bottomX, y + 1);
          } else {
            push(topX, y, x + 1, rightY);
            push(x, leftY, bottomX, y + 1);
          }
          break;
        }
        default:
          break;
      }
    }
  }

  return segments.slice(0, length);
}

function clampByte(value: number): number {
  if (value < 0) return 0;
  if (value > 255) return 255;
  return Math.round(value);
}
