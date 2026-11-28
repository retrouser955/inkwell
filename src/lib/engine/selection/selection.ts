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
const OUTLINE_DOWNSAMPLE_LIMIT = 4096;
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
  readonly mask: OffscreenCanvas;
  readonly width: number;
  readonly height: number;
  /** Tight box around pixels with alpha > 0, or null when nothing is selected. */
  bounds: SelectionBounds | null = null;
  /** Bumped on every mask change, including undo and redo. */
  version = 0;

  private readonly maskContext: OffscreenCanvasRenderingContext2D;
  private readonly temp: OffscreenCanvas;
  private readonly tempContext: OffscreenCanvasRenderingContext2D;
  private readonly onChange: () => void;
  private history: History | null = null;

  private outlineVersion = -1;
  private outline: Float32Array = EMPTY_OUTLINE;

  private wandBuffers: {
    visited: Uint8Array;
    mask: Uint8ClampedArray;
    image: ImageData;
  } | null = null;
  private wandStack = new Int32Array(0);
  private wandTop = 0;
  private blurScratch: Float32Array | null = null;
  private filterSupport: boolean | null = null;

  constructor(width: number, height: number, onChange: () => void = () => {}) {
    this.width = width;
    this.height = height;
    this.onChange = onChange;

    this.mask = new OffscreenCanvas(width, height);
    const maskContext = this.mask.getContext("2d");
    if (!maskContext) {
      throw new Error("Selection mask needs a 2D context.");
    }
    this.maskContext = maskContext;

    this.temp = new OffscreenCanvas(width, height);
    const tempContext = this.temp.getContext("2d");
    if (!tempContext) {
      throw new Error("Selection scratch mask needs a 2D context.");
    }
    this.tempContext = tempContext;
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

    this.mask.width = 1;
    this.mask.height = 1;
    this.temp.width = 1;
    this.temp.height = 1;
  }

  /**
   * Draws a white, antialiased shape onto the reusable scratch mask and
   * combines it with the selection.
   */
  applyShape(
    draw: (context: OffscreenCanvasRenderingContext2D) => void,
    mode: SelectMode = "replace",
    record = true,
  ): boolean {
    const shapeBounds = this.drawShape(draw);
    return this.combineShape(shapeBounds, mode, record);
  }

  selectAll(record = true): boolean {
    const rect: Rect = {
      x: 0,
      y: 0,
      width: this.width,
      height: this.height,
    };
    const beforeBounds = this.bounds;
    const before = this.readRegion(rect);

    const context = this.maskContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, this.width, this.height);
    context.restore();

    const newBounds: SelectionBounds = {
      x: 0,
      y: 0,
      w: this.width,
      h: this.height,
    };
    this.bounds = newBounds;
    const after = this.readRegion(rect);
    this.notify();
    this.record(
      "Select All",
      rect,
      before,
      after,
      beforeBounds,
      newBounds,
      record,
    );
    return true;
  }

  deselect(record = true): boolean {
    const oldBounds = this.bounds;
    if (!oldBounds) return false;

    const rect = toRect(oldBounds);
    const before = this.readRegion(rect);

    const context = this.maskContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.clearRect(0, 0, this.width, this.height);
    context.restore();

    this.bounds = null;
    const after = this.readRegion(rect);
    this.notify();
    this.record("Deselect", rect, before, after, oldBounds, null, record);
    return true;
  }

  invert(record = true): boolean {
    const rect: Rect = {
      x: 0,
      y: 0,
      width: this.width,
      height: this.height,
    };
    const beforeBounds = this.bounds;
    const before = this.readRegion(rect);

    // Keep the old mask in the scratch canvas before filling white, then
    // subtract it so every pixel ends up at 1 - oldAlpha.
    this.copyMaskToTemp();
    const context = this.maskContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, this.width, this.height);
    context.globalCompositeOperation = "destination-out";
    context.drawImage(this.temp, 0, 0);
    context.restore();

    const after = this.readRegion(rect);
    const newBounds = boundsFromImage(after, 0, 0);
    this.bounds = newBounds;
    this.notify();
    this.record(
      "Invert Selection",
      rect,
      before,
      after,
      beforeBounds,
      newBounds,
      record,
    );
    return true;
  }

  /**
   * Blurs the mask edge. Uses the canvas blur filter when the platform
   * supports it, otherwise a separable two-pass box blur on the alpha channel.
   */
  feather(radiusPx: number, record = true): boolean {
    if (!Number.isFinite(radiusPx) || radiusPx <= 0) return false;
    if (this.isEmpty()) return false;

    const radius = Math.min(500, radiusPx);
    const rect: Rect = {
      x: 0,
      y: 0,
      width: this.width,
      height: this.height,
    };
    const beforeBounds = this.bounds;
    const before = this.readRegion(rect);

    if (this.supportsFilter()) {
      this.tempContext.save();
      this.tempContext.setTransform(1, 0, 0, 1, 0, 0);
      this.tempContext.globalAlpha = 1;
      this.tempContext.globalCompositeOperation = "source-over";
      this.tempContext.clearRect(0, 0, this.width, this.height);
      this.tempContext.filter = `blur(${radius}px)`;
      this.tempContext.drawImage(this.mask, 0, 0);
      this.tempContext.filter = "none";
      this.tempContext.restore();

      const context = this.maskContext;
      context.save();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalAlpha = 1;
      context.globalCompositeOperation = "source-over";
      context.filter = "none";
      context.clearRect(0, 0, this.width, this.height);
      context.drawImage(this.temp, 0, 0);
      context.restore();
    } else {
      const working = this.readRegion(rect);
      this.boxBlurAlpha(working, radius);
      this.maskContext.putImageData(working, 0, 0);
    }

    const after = this.readRegion(rect);
    const newBounds = boundsFromImage(after, 0, 0);
    this.bounds = newBounds;
    this.notify();
    this.record(
      "Feather Selection",
      rect,
      before,
      after,
      beforeBounds,
      newBounds,
      record,
    );
    return true;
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

    const after = this.readRegion(rect);
    const newBounds = boundsFromImage(after, 0, 0);
    this.bounds = newBounds;
    this.notify();
    if (record && before) {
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
        for (let column = 0; column < width; column++) {
          if (!matches(column, row)) continue;
          writeSelected(result, column, row, width);
          if (column < minX) minX = column;
          if (column > maxX) maxX = column;
          if (row < minY) minY = row;
          if (row > maxY) maxY = row;
        }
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

        for (let column = left; column <= right; column++) {
          visited[spanY * width + column] = 1;
          writeSelected(result, column, spanY, width);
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

    this.tempContext.putImageData(buffers.image, 0, 0);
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
  ): SelectionBounds | null {
    const context = this.tempContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.clearRect(0, 0, this.width, this.height);
    context.fillStyle = "#ffffff";
    context.strokeStyle = "#ffffff";
    draw(context);
    context.restore();

    const image = context.getImageData(0, 0, this.width, this.height);
    return boundsFromImage(image, 0, 0);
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

    const before = this.readRegion(region);
    this.combine(mode);
    const after = this.readRegion(region);
    const newBounds = boundsFromImage(after, region.x, region.y);

    this.bounds = newBounds;
    this.notify();
    this.record(
      modeLabel(mode),
      region,
      before,
      after,
      oldBounds,
      newBounds,
      record,
    );
    return true;
  }

  private combine(mode: SelectMode): void {
    const context = this.maskContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.filter = "none";

    if (mode === "replace") {
      context.clearRect(0, 0, this.width, this.height);
      context.globalCompositeOperation = "source-over";
    } else if (mode === "add") {
      context.globalCompositeOperation = "source-over";
    } else if (mode === "subtract") {
      context.globalCompositeOperation = "destination-out";
    } else {
      context.globalCompositeOperation = "destination-in";
    }

    context.drawImage(this.temp, 0, 0);
    context.restore();
  }

  private copyMaskToTemp(): void {
    const context = this.tempContext;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.filter = "none";
    context.clearRect(0, 0, this.width, this.height);
    context.drawImage(this.mask, 0, 0);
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
    image: ImageData;
  } {
    const pixels = this.width * this.height;
    if (!this.wandBuffers || this.wandBuffers.visited.length !== pixels) {
      const mask = new Uint8ClampedArray(pixels * 4);
      this.wandBuffers = {
        visited: new Uint8Array(pixels),
        mask,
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
    const width = this.width;
    const height = this.height;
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

/** Bounds of alpha > 0 in a document-sized mask canvas. */
export function scanMaskBounds(
  canvas: OffscreenCanvas,
): SelectionBounds | null {
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  return boundsFromImage(image, 0, 0);
}

function boundsFromImage(
  image: ImageData,
  originX: number,
  originY: number,
): SelectionBounds | null {
  const width = image.width;
  const height = image.height;
  const data = image.data;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const base = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[base + x * 4 + 3] === 0) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (maxX < 0) return null;
  return {
    x: originX + minX,
    y: originY + minY,
    w: maxX - minX + 1,
    h: maxY - minY + 1,
  };
}

function writeSelected(
  mask: Uint8ClampedArray,
  x: number,
  y: number,
  width: number,
): void {
  const index = (y * width + x) * 4;
  mask[index] = 255;
  mask[index + 1] = 255;
  mask[index + 2] = 255;
  mask[index + 3] = 255;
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
