import type { History, HistoryEntry, Rect } from "./history";
import {
  blendToCompositeOperation,
  createLayer,
  markLayerDirty,
} from "./layer";
import type { BlendMode, Layer } from "./layer";
import {
  compositeDocument,
  createCompositeBuffers,
  releaseCanvas,
} from "./renderer";
import type { CompositeBuffers } from "./renderer";
import { fitPlacement } from "./importImage";
import { scanMaskBounds, Selection } from "./selection/selection";
import type {
  SelectMode,
  SelectionBounds,
  SelectionSource,
} from "./selection/selection";
import type { SelectionPreview } from "./selection/selectTool";
import {
  getSelectionClipboard,
  setSelectionClipboard,
  writeSelectionPngToSystemClipboard,
} from "./selection/clipboard";
import { FloatingSelection } from "./selection/transform";
import type { TransformRect } from "./selection/transform";

export type { BlendMode, Layer } from "./layer";
export type {
  SelectMode,
  SelectionBounds,
  SelectionSource,
} from "./selection/selection";

export type FlipAxis = "h" | "v";

/** Which pixels the magic wand samples. */
export type WandSample = "layer" | "composite";

export type LayerProperties = Partial<
  Pick<
    Layer,
    | "name"
    | "visible"
    | "locked"
    | "alphaLock"
    | "opacity"
    | "blend"
    | "clipped"
  >
>;

export const MAX_LAYERS = 20;
const CANVAS_BYTES_PER_PIXEL = 4;
/** Must match the collaboration tile size in `collab/tiles.ts`. */
const STROKE_TILE_SIZE = 128;

/** Layer data used when constructing a document that was loaded from a file. */
export interface DocumentLayerInit {
  id: string;
  name: string;
  canvas: OffscreenCanvas;
  visible: boolean;
  locked: boolean;
  alphaLock: boolean;
  opacity: number;
  blend: BlendMode;
  clipped: boolean;
}

export interface DocumentInit {
  /** Bottom-to-top, with at least one layer. */
  layers: DocumentLayerInit[];
  activeLayerId: string;
}

export class Document {
  readonly width: number;
  readonly height: number;
  /** Bottom-to-top. */
  readonly layers: Layer[] = [];
  activeLayerId: string;
  readonly strokeCanvas: OffscreenCanvas;
  /** Raw stroke buffer with the selection mask applied, when needed. */
  readonly selection: Selection;
  /** Transient drag shape for the select tool; never part of the document. */
  selectionPreview: SelectionPreview | null = null;
  /** Lift pixels currently being transformed, or null. */
  floatingSelection: FloatingSelection | null = null;
  /** True while the pointer is actively moving a transform handle. */
  transformDragging = false;
  /** Bumped on any floating matrix change so the renderer recomposites. */
  transformVersion = 0;
  strokeActive = false;
  /** Bumped at every stroke start so GPU renderers can clear stale previews. */
  strokeGeneration = 0;
  strokeGrained = false;
  strokeClipped = false;
  strokeOpacity = 1;
  strokeErases = false;
  /**
   * Optional collaboration guard: returns a notice message when editing the
   * given layer is blocked (for example, another user owns its lock).
   */
  layerEditGuard: ((layerId: string) => string | null) | null = null;
  /** True only while emitChange runs for a remote collaborator update. */
  changeIsRemote = false;
  /**
   * Bumped when pixels change outside an active stroke's dirty tracking (remote
   * tiles, layer operations), so incremental stroke composites fall back to a
   * full rebuild.
   */
  externalPixelVersion = 0;
  /**
   * Optional provider (set by an attached renderer) returning an up-to-date
   * flattened document composite, so thumbnails can reuse it instead of
   * flattening the stack again.
   */
  compositeCanvasProvider: (() => OffscreenCanvas | null) | null = null;
  /**
   * Optional GPU-renderer thumbnail provider. Returns a small canvas holding
   * the flattened document scaled to `maxSize` without allocating a
   * document-sized Canvas2D composite. The returned canvas is owned by the
   * provider and reused on later calls.
   */
  compositeThumbnailProvider:
    | ((maxSize: number) => OffscreenCanvas | null)
    | null = null;

  private history: History | null = null;
  private readonly changeListeners = new Set<() => void>();
  private readonly noticeListeners = new Set<(message: string) => void>();
  private readonly transformListeners = new Set<(active: boolean) => void>();
  private readonly pixelListeners = new Set<
    (
      layerId: string,
      rect: Rect,
      tiles: Int32Array | null,
      tileCount: number,
    ) => void
  >();
  private nextLayerId = 0;
  private nextLayerNumber = 1;
  private disposed = false;
  /** Document-sized scratch buffer shared by every flip. */
  private flipCanvas: OffscreenCanvas | null = null;
  /** Reused target and buffers for composite magic-wand sampling. */
  private wandCanvas: OffscreenCanvas | null = null;
  private wandBuffers: CompositeBuffers | null = null;
  /** Allocated on first grain or selection-clipped stroke. */
  private grainedCanvas: OffscreenCanvas | null = null;
  private clippedCanvas: OffscreenCanvas | null = null;
  /** Dirty region touched by the active stroke since the last composite. */
  private strokeDirtyValid = false;
  private strokeDirtyMinX = 0;
  private strokeDirtyMinY = 0;
  private strokeDirtyMaxX = 0;
  private strokeDirtyMaxY = 0;
  private readonly strokeDirtyRect: Rect = {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  };
  /** Exact 128px tile grid indices touched by the active stroke. */
  private tileCols = 0;
  private tileRows = 0;
  private tileMarks: Uint8Array | null = null;
  private tileList: Int32Array | null = null;
  private tileCount = 0;

  constructor(width = 2048, height = 2048, init?: DocumentInit) {
    this.width = width;
    this.height = height;
    this.strokeCanvas = new OffscreenCanvas(width, height);
    this.selection = new Selection(width, height, () => this.emitChange());

    if (init) {
      if (init.layers.length === 0) {
        throw new Error("A document needs at least one layer.");
      }

      for (const layer of init.layers) {
        this.layers.push({
          id: layer.id,
          name: layer.name,
          canvas: layer.canvas,
          visible: layer.visible,
          locked: layer.locked,
          alphaLock: layer.alphaLock,
          opacity: clamp01(layer.opacity),
          blend: layer.blend,
          clipped: layer.clipped,
          dirtyVersion: 0,
        });
      }

      this.activeLayerId = this.getLayer(init.activeLayerId)
        ? init.activeLayerId
        : this.layers[this.layers.length - 1].id;
      this.restoreCounters();
      return;
    }

    const background = createLayer(this.newLayerId(), width, height, {
      name: "Background",
      fill: "#ffffff",
    });
    const layer1 = this.createTransparentLayer();

    this.layers.push(background, layer1);
    this.activeLayerId = layer1.id;
  }

  /** Grain-masked stroke buffer, allocated only when a grained stroke runs. */
  get grainedStrokeCanvas(): OffscreenCanvas {
    if (!this.grainedCanvas) {
      this.grainedCanvas = new OffscreenCanvas(this.width, this.height);
    }
    return this.grainedCanvas;
  }

  /** Selection-clipped stroke buffer, allocated only when needed. */
  get clippedStrokeCanvas(): OffscreenCanvas {
    if (!this.clippedCanvas) {
      this.clippedCanvas = new OffscreenCanvas(this.width, this.height);
    }
    return this.clippedCanvas;
  }

  peekGrainedStrokeCanvas(): OffscreenCanvas | null {
    return this.grainedCanvas;
  }

  peekClippedStrokeCanvas(): OffscreenCanvas | null {
    return this.clippedCanvas;
  }

  get activeLayer(): Layer {
    const layers = this.layers;
    for (let i = 0; i < layers.length; i++) {
      if (layers[i].id === this.activeLayerId) return layers[i];
    }
    return layers[layers.length - 1];
  }

  attachHistory(history: History): void {
    this.history = history;
    this.selection.attachHistory(history);
  }

  /**
   * Releases everything a replaced document holds: listeners, history, layer
   * canvases, and the document-sized stroke buffers. Safe to call twice.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.strokeActive = false;
    this.strokeGrained = false;
    this.strokeClipped = false;
    this.selectionPreview = null;
    this.strokeOpacity = 1;
    this.strokeErases = false;
    this.strokeDirtyValid = false;
    this.tileCount = 0;
    this.tileMarks = null;
    this.tileList = null;

    this.changeListeners.clear();
    this.noticeListeners.clear();
    this.transformListeners.clear();
    this.pixelListeners.clear();
    this.history = null;
    this.compositeCanvasProvider = null;
    this.compositeThumbnailProvider = null;
    this.selection.dispose();

    if (this.floatingSelection) {
      this.floatingSelection.dispose();
      this.floatingSelection = null;
    }
    this.transformDragging = false;

    for (const layer of this.layers) {
      layer.canvas.width = 1;
      layer.canvas.height = 1;
    }
    this.layers.length = 0;

    // Shrinking the canvases frees their backing stores immediately instead of
    // waiting for the garbage collector.
    this.strokeCanvas.width = 1;
    this.strokeCanvas.height = 1;
    if (this.grainedCanvas) {
      this.grainedCanvas.width = 1;
      this.grainedCanvas.height = 1;
      this.grainedCanvas = null;
    }
    if (this.clippedCanvas) {
      this.clippedCanvas.width = 1;
      this.clippedCanvas.height = 1;
      this.clippedCanvas = null;
    }

    if (this.flipCanvas) {
      this.flipCanvas.width = 1;
      this.flipCanvas.height = 1;
      this.flipCanvas = null;
    }

    if (this.wandCanvas) {
      this.wandCanvas.width = 1;
      this.wandCanvas.height = 1;
      this.wandCanvas = null;
    }

    if (this.wandBuffers) {
      this.wandBuffers.dispose();
      this.wandBuffers = null;
    }
  }

  /** Subscribes to layer and pixel changes. Returns an unsubscribe function. */
  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  emitChange(): void {
    for (const listener of this.changeListeners) listener();
  }

  /**
   * Subscribes to committed pixel edits with the affected document rectangle.
   * Used by collaboration tile sync; remote tile application does not emit.
   */
  onPixelsChanged(
    listener: (
      layerId: string,
      rect: Rect,
      tiles: Int32Array | null,
      tileCount: number,
    ) => void,
  ): () => void {
    this.pixelListeners.add(listener);
    return () => {
      this.pixelListeners.delete(listener);
    };
  }

  /**
   * Reports a committed pixel edit. `tiles`/`tileCount` optionally carry the
   * exact 128px tile indices touched by a stroke (row-major in a
   * `tileCols`-wide grid); listeners must read them before returning.
   */
  notifyPixelsChanged(
    layerId: string,
    rect: Rect,
    tiles: Int32Array | null = null,
    tileCount = 0,
  ): void {
    if (rect.width <= 0 || rect.height <= 0) return;
    this.externalPixelVersion++;
    for (const listener of this.pixelListeners) {
      listener(layerId, rect, tiles, tileCount);
    }
  }

  /** Exact tile count in the document's tile grid. */
  get tileColumnCount(): number {
    return Math.ceil(this.width / STROKE_TILE_SIZE);
  }

  /**
   * Expands the dirty region the active stroke has touched since the renderer
   * last composited, in document pixels. The renderer consumes it to update
   * only that rectangle of the cached composite.
   */
  expandStrokeDirty(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
  ): void {
    if (!this.strokeDirtyValid) {
      this.strokeDirtyMinX = minX;
      this.strokeDirtyMinY = minY;
      this.strokeDirtyMaxX = maxX;
      this.strokeDirtyMaxY = maxY;
      this.strokeDirtyValid = true;
    } else {
      if (minX < this.strokeDirtyMinX) this.strokeDirtyMinX = minX;
      if (minY < this.strokeDirtyMinY) this.strokeDirtyMinY = minY;
      if (maxX > this.strokeDirtyMaxX) this.strokeDirtyMaxX = maxX;
      if (maxY > this.strokeDirtyMaxY) this.strokeDirtyMaxY = maxY;
    }
    this.markStrokeTiles(minX, minY, maxX, maxY);
  }

  /** Returns the clamped pending stroke rect and clears it, or null when empty. */
  consumeStrokeDirtyRect(): Rect | null {
    if (!this.strokeDirtyValid) return null;
    this.strokeDirtyValid = false;

    const x = Math.max(0, Math.floor(this.strokeDirtyMinX));
    const y = Math.max(0, Math.floor(this.strokeDirtyMinY));
    const right = Math.min(this.width, Math.ceil(this.strokeDirtyMaxX));
    const bottom = Math.min(this.height, Math.ceil(this.strokeDirtyMaxY));
    if (right <= x || bottom <= y) return null;

    const rect = this.strokeDirtyRect;
    rect.x = x;
    rect.y = y;
    rect.width = right - x;
    rect.height = bottom - y;
    return rect;
  }

  clearStrokeDirty(): void {
    this.strokeDirtyValid = false;
    if (this.tileMarks && this.tileList) {
      for (let i = 0; i < this.tileCount; i++) {
        this.tileMarks[this.tileList[i]] = 0;
      }
    }
    this.tileCount = 0;
  }

  /** Exact tiles touched so far by the active stroke, or null. */
  get strokeTiles(): Int32Array | null {
    return this.tileCount > 0 ? this.tileList : null;
  }

  get strokeTileCount(): number {
    return this.tileCount;
  }

  private markStrokeTiles(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
  ): void {
    if (!this.tileMarks || !this.tileList) {
      this.tileCols = Math.ceil(this.width / STROKE_TILE_SIZE);
      this.tileRows = Math.ceil(this.height / STROKE_TILE_SIZE);
      const total = this.tileCols * this.tileRows;
      this.tileMarks = new Uint8Array(total);
      this.tileList = new Int32Array(total);
    }
    if (
      maxX <= 0 ||
      maxY <= 0 ||
      minX >= this.width ||
      minY >= this.height ||
      maxX <= minX ||
      maxY <= minY
    ) {
      return;
    }

    const tx0 = Math.max(0, Math.floor(minX / STROKE_TILE_SIZE));
    const ty0 = Math.max(0, Math.floor(minY / STROKE_TILE_SIZE));
    const tx1 = Math.min(
      this.tileCols - 1,
      Math.floor(maxX / STROKE_TILE_SIZE),
    );
    const ty1 = Math.min(
      this.tileRows - 1,
      Math.floor(maxY / STROKE_TILE_SIZE),
    );
    if (tx1 < tx0 || ty1 < ty0) return;

    const marks = this.tileMarks;
    const list = this.tileList;
    const cols = this.tileCols;
    for (let ty = ty0; ty <= ty1; ty++) {
      const row = ty * cols;
      for (let tx = tx0; tx <= tx1; tx++) {
        const index = row + tx;
        if (marks[index] === 0) {
          marks[index] = 1;
          list[this.tileCount++] = index;
        }
      }
    }
  }

  /** Subscribes to short user-facing refusals such as locked layers. */
  onNotice(listener: (message: string) => void): () => void {
    this.noticeListeners.add(listener);
    return () => {
      this.noticeListeners.delete(listener);
    };
  }

  emitNotice(message: string): void {
    for (const listener of this.noticeListeners) listener(message);
  }

  /** Notifies the page when a floating transform starts or ends. */
  onTransformChange(listener: (active: boolean) => void): () => void {
    this.transformListeners.add(listener);
    return () => {
      this.transformListeners.delete(listener);
    };
  }

  markTransformChanged(): void {
    this.transformVersion++;
  }

  getLayer(id: string): Layer | undefined {
    const layers = this.layers;
    for (let i = 0; i < layers.length; i++) {
      if (layers[i].id === id) return layers[i];
    }
    return undefined;
  }

  setActive(id: string): boolean {
    if (!this.getLayer(id)) return false;
    if (id === this.activeLayerId) return true;

    this.ensureTransformCommitted();
    this.activeLayerId = id;
    this.emitChange();
    return true;
  }

  /** Inserts a transparent layer above `afterId`, defaulting to the active layer. */
  addLayer(afterId?: string): Layer | null {
    this.ensureTransformCommitted();
    if (this.layers.length >= MAX_LAYERS) return null;

    const anchorIndex = this.indexOf(afterId ?? this.activeLayerId);
    if (anchorIndex < 0) return null;

    const index = anchorIndex + 1;
    const layer = this.createTransparentLayer();
    const previousActiveId = this.activeLayerId;

    this.layers.splice(index, 0, layer);
    this.activeLayerId = layer.id;

    this.pushHistory(
      new DocumentEditEntry(
        "Add Layer",
        0,
        () => {
          this.removeLayerObject(layer.id);
          this.activeLayerId = this.fallbackActiveId(previousActiveId);
        },
        () => {
          this.layers.splice(Math.min(index, this.layers.length), 0, layer);
          this.activeLayerId = layer.id;
        },
      ),
    );

    this.emitChange();
    return layer;
  }

  /**
   * Inserts an imported image as a new layer above the active one. The layer
   * add and its pixels share one history entry. When `adjustAfterImport` is
   * set, the placed rectangle is selected and a floating transform begins, the
   * same way paste works, so the user can reposition the image immediately.
   */
  importImageAsLayer(
    image: OffscreenCanvas,
    filename: string,
    adjustAfterImport = false,
  ): Layer | null {
    this.ensureTransformCommitted();
    if (this.strokeActive) {
      this.emitNotice("Finish the current stroke first");
      return null;
    }
    if (this.layers.length >= MAX_LAYERS) {
      this.emitNotice("Layer limit reached (20)");
      return null;
    }

    const imageWidth = image.width;
    const imageHeight = image.height;
    if (imageWidth <= 0 || imageHeight <= 0) return null;

    const placement = fitPlacement(
      imageWidth,
      imageHeight,
      this.width,
      this.height,
    );
    const drawWidth = Math.max(1, Math.round(imageWidth * placement.scale));
    const drawHeight = Math.max(1, Math.round(imageHeight * placement.scale));
    const drawX = placement.x;
    const drawY = placement.y;

    const layer = createLayer(this.newLayerId(), this.width, this.height, {
      name: layerNameFromFilename(filename),
    });
    const context = layer.canvas.getContext("2d");
    if (!context) return null;

    context.imageSmoothingEnabled = placement.scale !== 1;
    if (placement.scale !== 1) {
      context.imageSmoothingQuality = "high";
    }
    context.drawImage(image, drawX, drawY, drawWidth, drawHeight);
    markLayerDirty(layer);

    const anchorIndex = this.indexOf(this.activeLayerId);
    const index = anchorIndex < 0 ? this.layers.length : anchorIndex + 1;
    const previousActiveId = this.activeLayerId;

    this.layers.splice(index, 0, layer);
    this.activeLayerId = layer.id;

    const oldBounds = this.selection.bounds;
    let newBounds: SelectionBounds | null = null;
    let maskRect: Rect | null = null;
    let maskBefore: ImageData | null = null;
    let maskAfter: ImageData | null = null;

    if (adjustAfterImport) {
      const mask = new OffscreenCanvas(this.width, this.height);
      const maskContext = mask.getContext("2d");
      if (maskContext) {
        maskContext.fillStyle = "#ffffff";
        maskContext.fillRect(drawX, drawY, drawWidth, drawHeight);
        newBounds = scanMaskBounds(mask, {
          x: drawX,
          y: drawY,
          w: drawWidth,
          h: drawHeight,
        });

        maskRect = unionSelectionRects(
          oldBounds,
          newBounds,
          this.width,
          this.height,
        );
        const selectionContext = this.selection.mask.getContext("2d");
        if (maskRect && selectionContext) {
          maskBefore = selectionContext.getImageData(
            maskRect.x,
            maskRect.y,
            maskRect.width,
            maskRect.height,
          );
        }

        this.selection.replaceMask(mask, newBounds);
        releaseCanvas(mask);

        if (maskRect && selectionContext) {
          maskAfter = selectionContext.getImageData(
            maskRect.x,
            maskRect.y,
            maskRect.width,
            maskRect.height,
          );
        }
      }
    }

    this.pushHistory(
      new DocumentEditEntry(
        "Import Image",
        this.layerBytes() +
          (maskBefore?.data.byteLength ?? 0) +
          (maskAfter?.data.byteLength ?? 0),
        () => {
          this.removeLayerObject(layer.id);
          this.activeLayerId = this.fallbackActiveId(previousActiveId);
          if (maskRect && maskBefore) {
            this.selection.restoreRegion(maskBefore, maskRect, oldBounds);
          }
        },
        () => {
          this.layers.splice(Math.min(index, this.layers.length), 0, layer);
          this.activeLayerId = layer.id;
          if (maskRect && maskAfter) {
            this.selection.restoreRegion(maskAfter, maskRect, newBounds);
          }
        },
      ),
    );

    this.emitChange();

    if (newBounds) this.beginTransform();
    return layer;
  }

  removeLayer(id: string): boolean {
    this.ensureTransformCommitted();
    if (this.layers.length <= 1) return false;

    const index = this.indexOf(id);
    if (index < 0) return false;

    const layer = this.layers[index];
    const previousActiveId = this.activeLayerId;

    this.layers.splice(index, 1);
    if (this.activeLayerId === id) {
      this.activeLayerId =
        this.layers[Math.min(index, this.layers.length - 1)].id;
    }
    const nextActiveId = this.activeLayerId;

    this.pushHistory(
      new DocumentEditEntry(
        "Delete Layer",
        this.layerBytes(),
        () => {
          this.layers.splice(Math.min(index, this.layers.length), 0, layer);
          this.activeLayerId = this.fallbackActiveId(previousActiveId);
        },
        () => {
          this.removeLayerObject(id);
          this.activeLayerId = this.fallbackActiveId(nextActiveId);
        },
      ),
    );

    this.emitChange();
    return true;
  }

  duplicateLayer(id: string): Layer | null {
    this.ensureTransformCommitted();
    if (this.layers.length >= MAX_LAYERS) return null;

    const index = this.indexOf(id);
    if (index < 0) return null;

    const source = this.layers[index];
    const copy = createLayer(this.newLayerId(), this.width, this.height, {
      name: `${source.name} copy`,
      visible: source.visible,
      locked: source.locked,
      alphaLock: source.alphaLock,
      opacity: source.opacity,
      blend: source.blend,
      clipped: source.clipped,
    });

    const context = copy.canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(source.canvas, 0, 0);

    const insertIndex = index + 1;
    const previousActiveId = this.activeLayerId;

    this.layers.splice(insertIndex, 0, copy);
    this.activeLayerId = copy.id;

    this.pushHistory(
      new DocumentEditEntry(
        "Duplicate Layer",
        this.layerBytes(),
        () => {
          this.removeLayerObject(copy.id);
          this.activeLayerId = this.fallbackActiveId(previousActiveId);
        },
        () => {
          this.layers.splice(
            Math.min(insertIndex, this.layers.length),
            0,
            copy,
          );
          this.activeLayerId = copy.id;
        },
      ),
    );

    this.emitChange();
    return copy;
  }

  /** Moves a layer to a bottom-to-top index, clamped into range. */
  moveLayer(id: string, newIndex: number): boolean {
    this.ensureTransformCommitted();
    const from = this.indexOf(id);
    if (from < 0) return false;

    const to = clampIndex(newIndex, this.layers.length);
    if (to === from) return true;

    this.moveLayerTo(id, to);
    this.pushHistory(
      new DocumentEditEntry(
        "Reorder Layer",
        0,
        () => this.moveLayerTo(id, from),
        () => this.moveLayerTo(id, to),
      ),
    );

    this.emitChange();
    return true;
  }

  updateLayer(id: string, partial: LayerProperties): boolean {
    this.ensureTransformCommitted();
    const layer = this.getLayer(id);
    if (!layer) return false;

    const before = readLayerProperties(layer);
    applyLayerProperties(layer, partial);
    const after = readLayerProperties(layer);
    if (sameLayerProperties(before, after)) return true;

    this.pushHistory(
      new DocumentEditEntry(
        "Layer Properties",
        0,
        () => applyLayerProperties(layer, before),
        () => applyLayerProperties(layer, after),
      ),
    );

    this.emitChange();
    return true;
  }

  /**
   * Applies layer metadata from a collaborator without adding a local history
   * entry or touching pixel dirty versions.
   */
  applyRemoteLayerProperties(id: string, partial: LayerProperties): boolean {
    const layer = this.getLayer(id);
    if (!layer) return false;

    const before = readLayerProperties(layer);
    applyLayerProperties(layer, partial);
    const after = readLayerProperties(layer);
    if (sameLayerProperties(before, after)) return true;

    this.changeIsRemote = true;
    try {
      this.emitChange();
    } finally {
      this.changeIsRemote = false;
    }
    return true;
  }

  /**
   * Replaces one tile of a layer with decoded remote pixels, without adding a
   * local history entry. Bumps dirtyVersion so thumbnails and the composite
   * rebuild; the remote change flag stops the project autosave/notify loop.
   */
  applyRemoteTile(
    layerId: string,
    x: number,
    y: number,
    width: number,
    height: number,
    image: CanvasImageSource,
    emit = true,
  ): boolean {
    const layer = this.getLayer(layerId);
    if (!layer) return false;
    const context = layer.canvas.getContext("2d");
    if (!context) return false;

    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.clearRect(x, y, width, height);
    context.drawImage(image, x, y, width, height);
    context.restore();
    markLayerDirty(layer);
    this.externalPixelVersion++;
    if (emit) this.emitRemoteChange();
    return true;
  }

  /** Emits a remote change event without marking the project dirty locally. */
  emitRemoteChange(): void {
    this.changeIsRemote = true;
    try {
      this.emitChange();
    } finally {
      this.changeIsRemote = false;
    }
  }

  /**
   * Applies layer properties without a history entry, for live slider previews.
   * Callers commit the interaction through updateLayer afterwards.
   */
  previewLayer(id: string, partial: LayerProperties): boolean {
    this.ensureTransformCommitted();
    const layer = this.getLayer(id);
    if (!layer) return false;

    applyLayerProperties(layer, partial);
    this.emitChange();
    return true;
  }

  clearLayer(id: string): boolean {
    this.ensureTransformCommitted();
    const layer = this.getLayer(id);
    if (!layer || layer.locked) return false;

    const context = layer.canvas.getContext("2d");
    if (!context) return false;

    const before = context.getImageData(0, 0, this.width, this.height);

    context.clearRect(0, 0, this.width, this.height);
    markLayerDirty(layer);
    const fullRect: Rect = {
      x: 0,
      y: 0,
      width: this.width,
      height: this.height,
    };
    this.notifyPixelsChanged(layer.id, fullRect);

    this.pushHistory(
      new DocumentEditEntry(
        "Clear Layer",
        before.data.byteLength,
        () => {
          context.putImageData(before, 0, 0);
          markLayerDirty(layer);
          this.notifyPixelsChanged(layer.id, fullRect);
        },
        () => {
          context.clearRect(0, 0, this.width, this.height);
          markLayerDirty(layer);
          this.notifyPixelsChanged(layer.id, fullRect);
        },
      ),
    );

    this.emitChange();
    return true;
  }

  /**
   * Mirrors the pixels of every layer as one undoable step. Locks do not block
   * a canvas flip: the whole artwork must stay aligned.
   */
  flipDocument(axis: FlipAxis): boolean {
    this.ensureTransformCommitted();
    if (this.strokeActive) return false;

    const ids = this.layers.map((layer) => layer.id);
    if (ids.length === 0 || !this.flipLayers(ids, axis)) return false;

    this.pushHistory(
      new DocumentEditEntry(
        "Flip Canvas",
        0,
        () => this.flipLayers(ids, axis),
        () => this.flipLayers(ids, axis),
      ),
    );

    this.emitChange();
    return true;
  }

  /** Mirrors one layer. Locked layers refuse the change. */
  flipLayer(id: string, axis: FlipAxis): boolean {
    this.ensureTransformCommitted();
    if (this.strokeActive) return false;

    const layer = this.getLayer(id);
    if (!layer || layer.locked) return false;
    if (!this.ensureFlipCanvas()) return false;

    this.flipLayerPixels(layer, axis);

    this.pushHistory(
      new DocumentEditEntry(
        "Flip Layer",
        0,
        () => this.flipLayerById(id, axis),
        () => this.flipLayerById(id, axis),
      ),
    );

    this.emitChange();
    return true;
  }

  selectAll(): boolean {
    this.ensureTransformCommitted();
    return this.selection.selectAll();
  }

  deselect(): boolean {
    this.ensureTransformCommitted();
    return this.selection.deselect();
  }

  invertSelection(): boolean {
    this.ensureTransformCommitted();
    return this.selection.invert();
  }

  featherSelection(radiusPx: number): boolean {
    this.ensureTransformCommitted();
    return this.selection.feather(radiusPx);
  }

  applySelectionShape(
    draw: (context: OffscreenCanvasRenderingContext2D) => void,
    mode: SelectMode = "replace",
    hint: SelectionBounds | null = null,
  ): boolean {
    this.ensureTransformCommitted();
    return this.selection.applyShape(draw, mode, true, hint);
  }

  /**
   * Magic wand on the active layer or the flattened visible composite.
   * `contiguous` limits the fill to the connected region under the seed.
   */
  magicWand(
    x: number,
    y: number,
    tolerance: number,
    contiguous: boolean,
    mode: SelectMode = "replace",
    sample: WandSample = "layer",
  ): boolean {
    this.ensureTransformCommitted();
    let source: SelectionSource;
    if (sample === "composite") {
      const composite = this.compositeSource();
      if (!composite) return false;
      source = composite;
    } else {
      source = this.activeLayer.canvas;
    }

    return this.selection.floodSelect(
      source,
      x,
      y,
      tolerance,
      contiguous,
      mode,
    );
  }

  /**
   * Erases the masked pixels on the active layer. Partial mask alpha is
   * respected through destination-out and the whole edit is one history entry.
   */
  clearSelection(): boolean {
    this.ensureTransformCommitted();
    const bounds = this.selection.bounds;
    if (!bounds) {
      this.emitNotice("Nothing selected");
      return false;
    }

    const layer = this.activeLayer;
    if (layer.locked) {
      this.emitNotice("Layer is locked");
      return false;
    }
    if (!layer.visible) {
      this.emitNotice("Layer is hidden");
      return false;
    }
    if (layer.alphaLock) {
      this.emitNotice("Alpha lock blocks erasing");
      return false;
    }

    const context = layer.canvas.getContext("2d");
    if (!context) return false;

    const rect = rectFromSelectionBounds(bounds);
    const before = context.getImageData(
      rect.x,
      rect.y,
      rect.width,
      rect.height,
    );

    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "destination-out";
    context.drawImage(
      this.selection.mask,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
    );
    context.restore();
    markLayerDirty(layer);
    this.notifyPixelsChanged(layer.id, rect);

    let after: ImageData | null = null;
    const captureAfter = (): ImageData => {
      if (!after) {
        after = context.getImageData(
          rect.x,
          rect.y,
          rect.width,
          rect.height,
        );
      }
      return after;
    };
    this.pushHistory(
      new DocumentEditEntry(
        "Clear Selection",
        before.data.byteLength * 2,
        () => {
          captureAfter();
          context.putImageData(before, rect.x, rect.y);
          markLayerDirty(layer);
          this.notifyPixelsChanged(layer.id, rect);
        },
        () => {
          if (!after) return;
          context.putImageData(after, rect.x, rect.y);
          markLayerDirty(layer);
          this.notifyPixelsChanged(layer.id, rect);
        },
      ),
    );

    this.emitChange();
    return true;
  }

  /** Fills the masked area with a color, respecting alpha lock. */
  fillSelection(color: string): boolean {
    this.ensureTransformCommitted();
    const bounds = this.selection.bounds;
    if (!bounds) {
      this.emitNotice("Nothing selected");
      return false;
    }

    const layer = this.activeLayer;
    if (layer.locked) {
      this.emitNotice("Layer is locked");
      return false;
    }
    if (!layer.visible) {
      this.emitNotice("Layer is hidden");
      return false;
    }

    const context = layer.canvas.getContext("2d");
    if (!context) return false;

    const rect = rectFromSelectionBounds(bounds);
    const before = context.getImageData(
      rect.x,
      rect.y,
      rect.width,
      rect.height,
    );

    const fill = new OffscreenCanvas(rect.width, rect.height);
    const fillContext = fill.getContext("2d");
    if (!fillContext) return false;

    fillContext.fillStyle = color;
    fillContext.fillRect(0, 0, rect.width, rect.height);
    fillContext.globalCompositeOperation = "destination-in";
    fillContext.drawImage(
      this.selection.mask,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      0,
      0,
      rect.width,
      rect.height,
    );

    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = layer.alphaLock
      ? "source-atop"
      : "source-over";
    context.drawImage(fill, rect.x, rect.y);
    context.restore();
    releaseCanvas(fill);
    markLayerDirty(layer);
    this.notifyPixelsChanged(layer.id, rect);

    let after: ImageData | null = null;
    const captureAfter = (): ImageData => {
      if (!after) {
        after = context.getImageData(
          rect.x,
          rect.y,
          rect.width,
          rect.height,
        );
      }
      return after;
    };
    this.pushHistory(
      new DocumentEditEntry(
        "Fill Selection",
        before.data.byteLength * 2,
        () => {
          captureAfter();
          context.putImageData(before, rect.x, rect.y);
          markLayerDirty(layer);
          this.notifyPixelsChanged(layer.id, rect);
        },
        () => {
          if (!after) return;
          context.putImageData(after, rect.x, rect.y);
          markLayerDirty(layer);
          this.notifyPixelsChanged(layer.id, rect);
        },
      ),
    );

    this.emitChange();
    return true;
  }

  /** Copies masked pixels cropped to the selection bounds. No history. */
  copySelection(): boolean {
    this.ensureTransformCommitted();
    const bounds = this.selection.bounds;
    if (!bounds) {
      this.emitNotice("Nothing selected");
      return false;
    }

    const layer = this.activeLayer;
    const canvas = this.cropMaskedPixels(layer, bounds);
    if (!canvas) return false;

    setSelectionClipboard(canvas);
    writeSelectionPngToSystemClipboard(canvas);
    return true;
  }

  /** Copies and then erases the selected pixels as one history entry. */
  cutSelection(): boolean {
    this.ensureTransformCommitted();
    const bounds = this.selection.bounds;
    if (!bounds) {
      this.emitNotice("Nothing selected");
      return false;
    }

    const layer = this.activeLayer;
    if (layer.locked) {
      this.emitNotice("Layer is locked");
      return false;
    }
    if (!layer.visible) {
      this.emitNotice("Layer is hidden");
      return false;
    }
    if (layer.alphaLock) {
      this.emitNotice("Alpha lock blocks erasing");
      return false;
    }

    const context = layer.canvas.getContext("2d");
    if (!context) return false;

    const copied = this.cropMaskedPixels(layer, bounds);
    if (!copied) return false;
    setSelectionClipboard(copied);
    writeSelectionPngToSystemClipboard(copied);

    const rect = rectFromSelectionBounds(bounds);
    const before = context.getImageData(
      rect.x,
      rect.y,
      rect.width,
      rect.height,
    );

    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "destination-out";
    context.drawImage(
      this.selection.mask,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
    );
    context.restore();
    markLayerDirty(layer);
    this.notifyPixelsChanged(layer.id, rect);

    let after: ImageData | null = null;
    const captureAfter = (): ImageData => {
      if (!after) {
        after = context.getImageData(
          rect.x,
          rect.y,
          rect.width,
          rect.height,
        );
      }
      return after;
    };
    this.pushHistory(
      new DocumentEditEntry(
        "Cut Selection",
        before.data.byteLength * 2,
        () => {
          captureAfter();
          context.putImageData(before, rect.x, rect.y);
          markLayerDirty(layer);
          this.notifyPixelsChanged(layer.id, rect);
        },
        () => {
          if (!after) return;
          context.putImageData(after, rect.x, rect.y);
          markLayerDirty(layer);
          this.notifyPixelsChanged(layer.id, rect);
        },
      ),
    );

    this.emitChange();
    return true;
  }

  /**
   * Pastes the clipboard into a new layer above the active one, centers it on
   * the supplied document point (or the document center), selects the pasted
   * pixels, and starts a transform.
   */
  pasteClipboard(centerDocX?: number, centerDocY?: number): boolean {
    this.ensureTransformCommitted();
    const clipboard = getSelectionClipboard();
    if (!clipboard) {
      this.emitNotice("Clipboard is empty");
      return false;
    }
    if (this.layers.length >= MAX_LAYERS) {
      this.emitNotice("Layer limit reached (20)");
      return false;
    }

    const centerX = centerDocX ?? this.width * 0.5;
    const centerY = centerDocY ?? this.height * 0.5;
    const pasteX = Math.min(
      this.width - 1,
      Math.max(1 - clipboard.width, Math.round(centerX - clipboard.width * 0.5)),
    );
    const pasteY = Math.min(
      this.height - 1,
      Math.max(1 - clipboard.height, Math.round(centerY - clipboard.height * 0.5)),
    );

    const layer = this.createTransparentLayer();
    const layerContext = layer.canvas.getContext("2d");
    if (!layerContext) return false;

    layerContext.drawImage(clipboard.canvas, pasteX, pasteY);
    markLayerDirty(layer);

    const source = this.activeLayer;
    const previousActiveId = source.id;
    const index = this.indexOf(source.id) + 1;
    this.layers.splice(index, 0, layer);
    this.activeLayerId = layer.id;

    const newMask = new OffscreenCanvas(this.width, this.height);
    const newMaskContext = newMask.getContext("2d");
    if (!newMaskContext) {
      releaseCanvas(newMask);
      this.removeLayerObject(layer.id);
      this.activeLayerId = this.fallbackActiveId(previousActiveId);
      return false;
    }
    newMaskContext.drawImage(clipboard.canvas, pasteX, pasteY);
    const newMaskBounds = scanMaskBounds(newMask, {
      x: pasteX,
      y: pasteY,
      w: clipboard.width,
      h: clipboard.height,
    });

    const oldBounds = this.selection.bounds;
    const maskRect = unionSelectionRects(
      oldBounds,
      newMaskBounds,
      this.width,
      this.height,
    );
    const maskBefore = maskRect
      ? this.selection.mask
          .getContext("2d")
          ?.getImageData(
            maskRect.x,
            maskRect.y,
            maskRect.width,
            maskRect.height,
          ) ?? null
      : null;

    this.selection.replaceMask(newMask, newMaskBounds);
    releaseCanvas(newMask);

    const maskAfter = maskRect
      ? this.selection.mask
          .getContext("2d")
          ?.getImageData(
            maskRect.x,
            maskRect.y,
            maskRect.width,
            maskRect.height,
          ) ?? null
      : null;

    this.pushHistory(
      new DocumentEditEntry(
        "Paste",
        (maskBefore?.data.byteLength ?? 0) +
          (maskAfter?.data.byteLength ?? 0),
        () => {
          this.removeLayerObject(layer.id);
          this.activeLayerId = this.fallbackActiveId(previousActiveId);
          if (maskRect && maskBefore) {
            this.selection.restoreRegion(
              maskBefore,
              maskRect,
              oldBounds,
            );
          }
        },
        () => {
          this.layers.splice(Math.min(index, this.layers.length), 0, layer);
          this.activeLayerId = layer.id;
          if (maskRect && maskAfter) {
            this.selection.restoreRegion(
              maskAfter,
              maskRect,
              newMaskBounds,
            );
          }
        },
      ),
    );

    this.emitChange();

    if (newMaskBounds) this.beginTransform();
    return true;
  }

  /** Copies the selected pixels to a new layer in the same place. */
  duplicateToNewLayer(): boolean {
    this.ensureTransformCommitted();
    const bounds = this.selection.bounds;
    if (!bounds) {
      this.emitNotice("Nothing selected");
      return false;
    }
    if (this.layers.length >= MAX_LAYERS) {
      this.emitNotice("Layer limit reached (20)");
      return false;
    }

    const source = this.activeLayer;
    const layer = this.createTransparentLayer();
    const context = layer.canvas.getContext("2d");
    if (!context) return false;

    const rect = rectFromSelectionBounds(bounds);
    context.drawImage(
      source.canvas,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
    );
    context.globalCompositeOperation = "destination-in";
    context.drawImage(
      this.selection.mask,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
    );
    context.globalCompositeOperation = "source-over";
    markLayerDirty(layer);

    const previousActiveId = this.activeLayerId;
    const index = this.indexOf(source.id) + 1;
    this.layers.splice(index, 0, layer);
    this.activeLayerId = layer.id;

    this.pushHistory(
      new DocumentEditEntry(
        "Duplicate Selection",
        0,
        () => {
          this.removeLayerObject(layer.id);
          this.activeLayerId = this.fallbackActiveId(previousActiveId);
        },
        () => {
          this.layers.splice(Math.min(index, this.layers.length), 0, layer);
          this.activeLayerId = layer.id;
        },
      ),
    );

    this.emitChange();
    return true;
  }

  private cropMaskedPixels(
    layer: Layer,
    bounds: { x: number; y: number; w: number; h: number },
  ): OffscreenCanvas | null {
    const canvas = new OffscreenCanvas(bounds.w, bounds.h);
    const context = canvas.getContext("2d");
    if (!context) return null;

    context.drawImage(
      layer.canvas,
      bounds.x,
      bounds.y,
      bounds.w,
      bounds.h,
      0,
      0,
      bounds.w,
      bounds.h,
    );
    context.globalCompositeOperation = "destination-in";
    context.drawImage(
      this.selection.mask,
      bounds.x,
      bounds.y,
      bounds.w,
      bounds.h,
      0,
      0,
      bounds.w,
      bounds.h,
    );
    context.globalCompositeOperation = "source-over";
    return canvas;
  }

  /**
   * Lifts the selected pixels into a floating canvas and erases them from the
   * active layer. Cancel restores the snapshot; commit pushes one history
   * entry for the layer and mask together.
   */
  beginTransform(): boolean {
    if (this.floatingSelection) return true;
    if (this.strokeActive) return false;

    const bounds = this.selection.bounds;
    if (!bounds) {
      this.emitNotice("Nothing selected");
      return false;
    }

    const layer = this.activeLayer;
    if (layer.locked) {
      this.emitNotice("Layer is locked");
      return false;
    }
    if (!layer.visible) {
      this.emitNotice("Layer is hidden");
      return false;
    }

    const layerContext = layer.canvas.getContext("2d");
    if (!layerContext) return false;

    const srcRect: TransformRect = {
      x: bounds.x,
      y: bounds.y,
      w: bounds.w,
      h: bounds.h,
    };
    const beforeSnapshot = layerContext.getImageData(
      srcRect.x,
      srcRect.y,
      srcRect.w,
      srcRect.h,
    );

    const canvas = new OffscreenCanvas(srcRect.w, srcRect.h);
    const context = canvas.getContext("2d");
    if (!context) return false;

    context.drawImage(
      layer.canvas,
      srcRect.x,
      srcRect.y,
      srcRect.w,
      srcRect.h,
      0,
      0,
      srcRect.w,
      srcRect.h,
    );
    context.globalCompositeOperation = "destination-in";
    context.drawImage(
      this.selection.mask,
      srcRect.x,
      srcRect.y,
      srcRect.w,
      srcRect.h,
      0,
      0,
      srcRect.w,
      srcRect.h,
    );
    context.globalCompositeOperation = "source-over";

    layerContext.save();
    layerContext.setTransform(1, 0, 0, 1, 0, 0);
    layerContext.globalAlpha = 1;
    layerContext.globalCompositeOperation = "destination-out";
    layerContext.drawImage(
      this.selection.mask,
      srcRect.x,
      srcRect.y,
      srcRect.w,
      srcRect.h,
      srcRect.x,
      srcRect.y,
      srcRect.w,
      srcRect.h,
    );
    layerContext.restore();
    markLayerDirty(layer);
    this.notifyPixelsChanged(layer.id, {
      x: srcRect.x,
      y: srcRect.y,
      width: srcRect.w,
      height: srcRect.h,
    });

    this.floatingSelection = new FloatingSelection(
      canvas,
      srcRect,
      layer.id,
      beforeSnapshot,
    );
    this.transformDragging = false;
    this.markTransformChanged();
    this.emitTransformChange();
    this.emitChange();
    return true;
  }

  /** Draws the floating pixels and transformed mask, then pushes one entry. */
  commitTransform(): void {
    const floating = this.floatingSelection;
    if (!floating) return;

    const layer = this.getLayer(floating.layerId);
    const layerContext = layer?.canvas.getContext("2d");
    const selectionContext = this.selection.mask.getContext("2d");
    if (!layer || !layerContext || !selectionContext) {
      this.cancelTransform();
      return;
    }

    floating.updateDocumentBounds();
    const newBounds = floating.documentBounds;
    const union = clampRect(
      unionRects(floating.srcRect, {
        x: newBounds.x,
        y: newBounds.y,
        w: newBounds.w,
        h: newBounds.h,
      }),
      this.width,
      this.height,
    );
    if (!union) {
      this.cancelTransform();
      return;
    }

    // The layer has been erased inside srcRect since the lift. Restore those
    // original pixels into the union snapshot so undo covers the whole region.
    const layerBefore = layerContext.getImageData(
      union.x,
      union.y,
      union.width,
      union.height,
    );
    patchFromSnapshot(layerBefore, union, floating.beforeSnapshot, floating.srcRect);

    layerContext.save();
    layerContext.setTransform(1, 0, 0, 1, 0, 0);
    layerContext.globalAlpha = 1;
    layerContext.globalCompositeOperation = layer.alphaLock
      ? "source-atop"
      : "source-over";
    const matrix = floating.matrix;
    layerContext.setTransform(
      matrix.a,
      matrix.b,
      matrix.c,
      matrix.d,
      matrix.e,
      matrix.f,
    );
    layerContext.imageSmoothingEnabled = !floating.isIntegerTranslation();
    layerContext.imageSmoothingQuality = "high";
    layerContext.drawImage(floating.canvas, 0, 0);
    layerContext.restore();
    markLayerDirty(layer);
    this.notifyPixelsChanged(layer.id, union);

    const croppedMask = new OffscreenCanvas(
      floating.srcRect.w,
      floating.srcRect.h,
    );
    const croppedMaskContext = croppedMask.getContext("2d");
    const newMask = new OffscreenCanvas(this.width, this.height);
    const newMaskContext = newMask.getContext("2d");
    if (!croppedMaskContext || !newMaskContext) {
      releaseCanvas(croppedMask);
      releaseCanvas(newMask);
      this.cancelTransform();
      return;
    }

    croppedMaskContext.drawImage(
      this.selection.mask,
      floating.srcRect.x,
      floating.srcRect.y,
      floating.srcRect.w,
      floating.srcRect.h,
      0,
      0,
      floating.srcRect.w,
      floating.srcRect.h,
    );
    newMaskContext.imageSmoothingEnabled = !floating.isIntegerTranslation();
    newMaskContext.imageSmoothingQuality = "high";
    newMaskContext.setTransform(
      matrix.a,
      matrix.b,
      matrix.c,
      matrix.d,
      matrix.e,
      matrix.f,
    );
    newMaskContext.drawImage(croppedMask, 0, 0);
    releaseCanvas(croppedMask);

    const newMaskBounds = scanMaskBounds(newMask, newBounds);
    const maskUnion = clampRect(
      newMaskBounds
        ? unionRects(floating.srcRect, {
            x: newMaskBounds.x,
            y: newMaskBounds.y,
            w: newMaskBounds.w,
            h: newMaskBounds.h,
          })
        : floating.srcRect,
      this.width,
      this.height,
    );
    if (!maskUnion) {
      releaseCanvas(newMask);
      this.cancelTransform();
      return;
    }

    const maskBefore = selectionContext.getImageData(
      maskUnion.x,
      maskUnion.y,
      maskUnion.width,
      maskUnion.height,
    );
    this.selection.replaceMask(newMask, newMaskBounds);
    releaseCanvas(newMask);

    this.pushHistory(
      new TransformEntry(
        this,
        floating.layerId,
        union,
        layerBefore,
        maskUnion,
        maskBefore,
        floating.srcRect,
        newMaskBounds,
      ),
    );

    floating.dispose();
    this.floatingSelection = null;
    this.transformDragging = false;
    this.markTransformChanged();
    this.emitTransformChange();
    this.emitChange();
  }

  /** Restores the lifted pixels exactly and pushes no history. */
  cancelTransform(): void {
    const floating = this.floatingSelection;
    if (!floating) return;

    const layer = this.getLayer(floating.layerId);
    const layerContext = layer?.canvas.getContext("2d");
    if (layer && layerContext) {
      layerContext.putImageData(
        floating.beforeSnapshot,
        floating.srcRect.x,
        floating.srcRect.y,
      );
      markLayerDirty(layer);
      this.notifyPixelsChanged(layer.id, {
        x: floating.srcRect.x,
        y: floating.srcRect.y,
        width: floating.srcRect.w,
        height: floating.srcRect.h,
      });
    }

    floating.dispose();
    this.floatingSelection = null;
    this.transformDragging = false;
    this.markTransformChanged();
    this.emitTransformChange();
    this.emitChange();
  }

  /** Mirrors the floating content about its center, without history. */
  flipTransform(axis: "h" | "v"): boolean {
    const floating = this.floatingSelection;
    if (!floating) return false;
    floating.flip(axis);
    this.markTransformChanged();
    this.emitChange();
    return true;
  }

  private emitTransformChange(): void {
    const active = this.floatingSelection !== null;
    for (const listener of this.transformListeners) listener(active);
  }

  /** Any layer or selection mutation commits an active transform first. */
  private ensureTransformCommitted(): void {
    if (this.floatingSelection) this.commitTransform();
  }

  /** Merges a layer into the one below it, keeping the merged result undoable. */
  mergeDown(id: string): boolean {
    this.ensureTransformCommitted();
    if (this.layers.length <= 1) return false;

    const index = this.indexOf(id);
    if (index <= 0) return false;

    const upper = this.layers[index];
    const lower = this.layers[index - 1];
    if (upper.locked || lower.locked) return false;

    const lowerContext = lower.canvas.getContext("2d");
    if (!lowerContext) return false;

    const before = lowerContext.getImageData(
      0,
      0,
      this.width,
      this.height,
    );

    const previousActiveId = this.activeLayerId;
    const fullRect: Rect = {
      x: 0,
      y: 0,
      width: this.width,
      height: this.height,
    };

    const mergePixels = () => {
      lowerContext.save();
      lowerContext.setTransform(1, 0, 0, 1, 0, 0);
      lowerContext.globalAlpha = clamp01(upper.opacity);
      lowerContext.globalCompositeOperation = blendToCompositeOperation(
        upper.blend,
      );
      lowerContext.drawImage(upper.canvas, 0, 0);
      lowerContext.restore();
      markLayerDirty(lower);
      this.notifyPixelsChanged(lower.id, fullRect);
    };

    const restorePixels = () => {
      lowerContext.putImageData(before, 0, 0);
      markLayerDirty(lower);
      this.notifyPixelsChanged(lower.id, fullRect);
    };

    mergePixels();
    this.layers.splice(index, 1);
    this.activeLayerId = lower.id;

    this.pushHistory(
      new DocumentEditEntry(
        "Merge Down",
        before.data.byteLength,
        () => {
          restorePixels();
          this.layers.splice(Math.min(index, this.layers.length), 0, upper);
          this.activeLayerId = this.fallbackActiveId(previousActiveId);
        },
        () => {
          mergePixels();
          this.removeLayerObject(upper.id);
          this.activeLayerId = lower.id;
        },
      ),
    );

    this.emitChange();
    return true;
  }

  private newLayerId(): string {
    return `layer-${this.nextLayerId++}`;
  }

  /**
   * Advances the id and name counters past everything a loaded document
   * already uses, so later additions never collide with restored layers.
   */
  private restoreCounters(): void {
    let maxId = -1;
    let maxName = 0;

    for (const layer of this.layers) {
      const idMatch = /^layer-(\d+)$/.exec(layer.id);
      if (idMatch) {
        const id = Number(idMatch[1]);
        if (Number.isSafeInteger(id)) maxId = Math.max(maxId, id);
      }

      const nameMatch = /^Layer (\d+)$/.exec(layer.name);
      if (nameMatch) {
        const name = Number(nameMatch[1]);
        if (Number.isSafeInteger(name)) maxName = Math.max(maxName, name);
      }
    }

    this.nextLayerId = maxId + 1;
    this.nextLayerNumber = maxName + 1;
  }

  private nextLayerName(): string {
    return `Layer ${this.nextLayerNumber++}`;
  }

  private createTransparentLayer(): Layer {
    return createLayer(this.newLayerId(), this.width, this.height, {
      name: this.nextLayerName(),
    });
  }

  private indexOf(id: string): number {
    const layers = this.layers;
    for (let i = 0; i < layers.length; i++) {
      if (layers[i].id === id) return i;
    }
    return -1;
  }

  private moveLayerTo(id: string, index: number): void {
    const from = this.indexOf(id);
    if (from < 0) return;

    const [layer] = this.layers.splice(from, 1);
    const length = this.layers.length;
    const target =
      index < 0 ? 0 : index > length ? length : Math.trunc(index);
    this.layers.splice(target, 0, layer);
  }

  private removeLayerObject(id: string): void {
    const index = this.indexOf(id);
    if (index >= 0) this.layers.splice(index, 1);
  }

  private fallbackActiveId(preferredId: string): string {
    if (this.getLayer(preferredId)) return preferredId;
    return this.layers[this.layers.length - 1].id;
  }

  private layerBytes(): number {
    return this.width * this.height * CANVAS_BYTES_PER_PIXEL;
  }

  private ensureFlipCanvas(): boolean {
    if (this.flipCanvas) return true;
    this.flipCanvas = new OffscreenCanvas(this.width, this.height);
    return true;
  }

  /**
   * Flattens visible layers into a reused document-sized canvas for magic
   * wand sampling. Recomposited on every call so the wand never reads stale
   * pixels.
   */
  private compositeSource(): OffscreenCanvas | null {
    if (
      !this.wandCanvas ||
      !this.wandBuffers ||
      this.wandCanvas.width !== this.width ||
      this.wandCanvas.height !== this.height
    ) {
      this.wandCanvas = new OffscreenCanvas(this.width, this.height);
      this.wandBuffers = createCompositeBuffers(this.width, this.height);
    }

    const context = this.wandCanvas.getContext("2d");
    const buffers = this.wandBuffers;
    if (!context || !buffers) return null;

    compositeDocument(this, context, buffers);
    return this.wandCanvas;
  }

  private flipLayers(ids: readonly string[], axis: FlipAxis): boolean {
    if (!this.ensureFlipCanvas()) return false;

    for (const id of ids) {
      this.flipLayerById(id, axis);
    }

    // Pixels and the selection mask must mirror together, inside the same
    // history entry, so later clipped tools stay aligned.
    this.selection.flip(axis, false);
    return true;
  }

  private flipLayerById(id: string, axis: FlipAxis): void {
    const layer = this.getLayer(id);
    if (layer) this.flipLayerPixels(layer, axis);
  }

  private flipLayerPixels(layer: Layer, axis: FlipAxis): void {
    const temp = this.flipCanvas;
    if (!temp) return;

    const tempContext = temp.getContext("2d");
    const context = layer.canvas.getContext("2d");
    if (!tempContext || !context) return;

    tempContext.save();
    tempContext.setTransform(1, 0, 0, 1, 0, 0);
    tempContext.globalAlpha = 1;
    tempContext.globalCompositeOperation = "source-over";
    tempContext.imageSmoothingEnabled = false;
    tempContext.clearRect(0, 0, this.width, this.height);
    if (axis === "h") {
      tempContext.translate(this.width, 0);
      tempContext.scale(-1, 1);
    } else {
      tempContext.translate(0, this.height);
      tempContext.scale(1, -1);
    }
    tempContext.drawImage(layer.canvas, 0, 0);
    tempContext.restore();

    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, this.width, this.height);
    context.drawImage(temp, 0, 0);
    context.restore();

    markLayerDirty(layer);
    this.notifyPixelsChanged(layer.id, {
      x: 0,
      y: 0,
      width: this.width,
      height: this.height,
    });
  }

  private pushHistory(entry: HistoryEntry): void {
    this.history?.push(entry);
  }
}

class TransformEntry implements HistoryEntry {
  readonly label = "Transform Selection";
  readonly bytes: number;
  private readonly document: Document;
  private readonly layerId: string;
  private readonly layerRect: Rect;
  private readonly layerBefore: ImageData;
  private layerAfter: ImageData | null = null;
  private readonly selection: Selection;
  private readonly maskRect: Rect;
  private readonly maskBefore: ImageData;
  private maskAfter: ImageData | null = null;
  private readonly beforeMaskBounds: { x: number; y: number; w: number; h: number };
  private readonly afterMaskBounds: {
    x: number;
    y: number;
    w: number;
    h: number;
  } | null;

  constructor(
    document: Document,
    layerId: string,
    layerRect: Rect,
    layerBefore: ImageData,
    maskRect: Rect,
    maskBefore: ImageData,
    beforeMaskBounds: { x: number; y: number; w: number; h: number },
    afterMaskBounds: {
      x: number;
      y: number;
      w: number;
      h: number;
    } | null,
  ) {
    this.document = document;
    this.layerId = layerId;
    this.layerRect = layerRect;
    this.layerBefore = layerBefore;
    this.selection = document.selection;
    this.maskRect = maskRect;
    this.maskBefore = maskBefore;
    this.beforeMaskBounds = beforeMaskBounds;
    this.afterMaskBounds = afterMaskBounds;
    // The after snapshots are captured lazily on first undo; count both
    // snapshots up front so the history cap stays conservative.
    this.bytes =
      (layerBefore.data.byteLength + maskBefore.data.byteLength) * 2;
  }

  undo(): void {
    if (!this.layerAfter) {
      const layer = this.document.getLayer(this.layerId);
      const context = layer?.canvas.getContext("2d");
      if (context) {
        this.layerAfter = context.getImageData(
          this.layerRect.x,
          this.layerRect.y,
          this.layerRect.width,
          this.layerRect.height,
        );
      }
    }
    if (!this.maskAfter) {
      const context = this.selection.mask.getContext("2d");
      if (context) {
        this.maskAfter = context.getImageData(
          this.maskRect.x,
          this.maskRect.y,
          this.maskRect.width,
          this.maskRect.height,
        );
      }
    }
    this.restoreLayer(this.layerBefore);
    this.selection.restoreRegion(
      this.maskBefore,
      this.maskRect,
      this.beforeMaskBounds,
    );
  }

  redo(): void {
    if (this.layerAfter) this.restoreLayer(this.layerAfter);
    if (this.maskAfter) {
      this.selection.restoreRegion(
        this.maskAfter,
        this.maskRect,
        this.afterMaskBounds,
      );
    }
  }

  private restoreLayer(image: ImageData): void {
    const layer = this.document.getLayer(this.layerId);
    const context = layer?.canvas.getContext("2d");
    if (!layer || !context) return;
    context.putImageData(image, this.layerRect.x, this.layerRect.y);
    markLayerDirty(layer);
    this.document.notifyPixelsChanged(this.layerId, this.layerRect);
  }
}

class DocumentEditEntry implements HistoryEntry {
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

/** Filename without its extension, trimmed to the 24-character layer limit. */
function layerNameFromFilename(filename: string): string {
  const trimmed = filename.trim();
  const dot = trimmed.lastIndexOf(".");
  const base = dot > 0 ? trimmed.slice(0, dot) : trimmed;
  const name = base.trim().slice(0, 24);
  return name.length > 0 ? name : "Image";
}

function readLayerProperties(layer: Layer): LayerProperties {
  return {
    name: layer.name,
    visible: layer.visible,
    locked: layer.locked,
    alphaLock: layer.alphaLock,
    opacity: layer.opacity,
    blend: layer.blend,
    clipped: layer.clipped,
  };
}

function applyLayerProperties(
  layer: Layer,
  properties: LayerProperties,
): void {
  if (properties.name !== undefined) layer.name = properties.name;
  if (properties.visible !== undefined) layer.visible = properties.visible;
  if (properties.locked !== undefined) layer.locked = properties.locked;
  if (properties.alphaLock !== undefined) {
    layer.alphaLock = properties.alphaLock;
  }
  if (properties.opacity !== undefined) {
    layer.opacity = clamp01(properties.opacity);
  }
  if (properties.blend !== undefined) layer.blend = properties.blend;
  if (properties.clipped !== undefined) layer.clipped = properties.clipped;
}

function sameLayerProperties(
  a: LayerProperties,
  b: LayerProperties,
): boolean {
  return (
    a.name === b.name &&
    a.visible === b.visible &&
    a.locked === b.locked &&
    a.alphaLock === b.alphaLock &&
    a.opacity === b.opacity &&
    a.blend === b.blend &&
    a.clipped === b.clipped
  );
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function clampIndex(index: number, length: number): number {
  const last = Math.max(0, length - 1);
  return index < 0 ? 0 : index > last ? last : Math.trunc(index);
}

function unionRects(a: TransformRect, b: TransformRect): TransformRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.w, b.x + b.w);
  const bottom = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: right - x, h: bottom - y };
}

function rectFromSelectionBounds(bounds: {
  x: number;
  y: number;
  w: number;
  h: number;
}): Rect {
  return {
    x: bounds.x,
    y: bounds.y,
    width: bounds.w,
    height: bounds.h,
  };
}

function unionSelectionRects(
  a: { x: number; y: number; w: number; h: number } | null,
  b: { x: number; y: number; w: number; h: number } | null,
  width: number,
  height: number,
): Rect | null {
  if (!a && !b) return null;
  const rect = a && b ? unionRects(a, b) : (a ?? b);
  if (!rect) return null;
  return clampRect(rect, width, height);
}

function clampRect(
  rect: TransformRect,
  width: number,
  height: number,
): Rect | null {
  const x = Math.max(0, Math.floor(rect.x));
  const y = Math.max(0, Math.floor(rect.y));
  const right = Math.min(width, Math.ceil(rect.x + rect.w));
  const bottom = Math.min(height, Math.ceil(rect.y + rect.h));
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

/** Replaces the erased srcRect part of a changed-region snapshot. */
function patchFromSnapshot(
  target: ImageData,
  targetRect: Rect,
  snapshot: ImageData,
  snapshotRect: TransformRect,
): void {
  const destX = snapshotRect.x - targetRect.x;
  const destY = snapshotRect.y - targetRect.y;
  const copyWidth = Math.min(
    snapshot.width,
    targetRect.width - destX,
  );
  const copyHeight = Math.min(
    snapshot.height,
    targetRect.height - destY,
  );
  if (copyWidth <= 0 || copyHeight <= 0) return;

  const sourceRowBytes = snapshot.width * 4;
  const copyBytes = copyWidth * 4;
  for (let y = 0; y < copyHeight; y++) {
    const sourceStart = y * sourceRowBytes;
    const destStart = ((destY + y) * targetRect.width + destX) * 4;
    target.data.set(
      snapshot.data.subarray(sourceStart, sourceStart + copyBytes),
      destStart,
    );
  }
}
