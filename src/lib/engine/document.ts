import type { History, HistoryEntry } from "./history";
import {
  blendToCompositeOperation,
  createLayer,
  markLayerDirty,
} from "./layer";
import type { BlendMode, Layer } from "./layer";
import {
  compositeDocument,
  createCompositeBuffers,
} from "./renderer";
import type { CompositeBuffers } from "./renderer";
import { Selection } from "./selection/selection";
import type { SelectMode, SelectionSource } from "./selection/selection";
import type { SelectionPreview } from "./selection/selectTool";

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
  readonly grainedStrokeCanvas: OffscreenCanvas;
  /** Raw stroke buffer with the selection mask applied, when needed. */
  readonly clippedStrokeCanvas: OffscreenCanvas;
  /** Document-sized alpha mask plus its cached bounds and outline. */
  readonly selection: Selection;
  /** Transient drag shape for the select tool; never part of the document. */
  selectionPreview: SelectionPreview | null = null;
  strokeActive = false;
  strokeGrained = false;
  strokeClipped = false;
  strokeOpacity = 1;
  strokeErases = false;

  private history: History | null = null;
  private readonly changeListeners = new Set<() => void>();
  private nextLayerId = 0;
  private nextLayerNumber = 1;
  private disposed = false;
  /** Document-sized scratch buffer shared by every flip. */
  private flipCanvas: OffscreenCanvas | null = null;
  /** Reused target and buffers for composite magic-wand sampling. */
  private wandCanvas: OffscreenCanvas | null = null;
  private wandBuffers: CompositeBuffers | null = null;

  constructor(width = 2048, height = 2048, init?: DocumentInit) {
    this.width = width;
    this.height = height;
    this.strokeCanvas = new OffscreenCanvas(width, height);
    this.grainedStrokeCanvas = new OffscreenCanvas(width, height);
    this.clippedStrokeCanvas = new OffscreenCanvas(width, height);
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

    this.changeListeners.clear();
    this.history = null;
    this.selection.dispose();

    for (const layer of this.layers) {
      layer.canvas.width = 1;
      layer.canvas.height = 1;
    }
    this.layers.length = 0;

    // Shrinking the canvases frees their backing stores immediately instead of
    // waiting for the garbage collector.
    this.strokeCanvas.width = 1;
    this.strokeCanvas.height = 1;
    this.grainedStrokeCanvas.width = 1;
    this.grainedStrokeCanvas.height = 1;
    this.clippedStrokeCanvas.width = 1;
    this.clippedStrokeCanvas.height = 1;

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
      this.wandBuffers.group.width = 1;
      this.wandBuffers.group.height = 1;
      this.wandBuffers.clip.width = 1;
      this.wandBuffers.clip.height = 1;
      this.wandBuffers.layer.width = 1;
      this.wandBuffers.layer.height = 1;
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

    this.activeLayerId = id;
    this.emitChange();
    return true;
  }

  /** Inserts a transparent layer above `afterId`, defaulting to the active layer. */
  addLayer(afterId?: string): Layer | null {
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

  removeLayer(id: string): boolean {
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
   * Applies layer properties without a history entry, for live slider previews.
   * Callers commit the interaction through updateLayer afterwards.
   */
  previewLayer(id: string, partial: LayerProperties): boolean {
    const layer = this.getLayer(id);
    if (!layer) return false;

    applyLayerProperties(layer, partial);
    this.emitChange();
    return true;
  }

  clearLayer(id: string): boolean {
    const layer = this.getLayer(id);
    if (!layer || layer.locked) return false;

    const context = layer.canvas.getContext("2d");
    if (!context) return false;

    const before = context.getImageData(0, 0, this.width, this.height);

    context.clearRect(0, 0, this.width, this.height);
    markLayerDirty(layer);

    this.pushHistory(
      new DocumentEditEntry(
        "Clear Layer",
        before.data.byteLength,
        () => {
          context.putImageData(before, 0, 0);
          markLayerDirty(layer);
        },
        () => {
          context.clearRect(0, 0, this.width, this.height);
          markLayerDirty(layer);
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
    return this.selection.selectAll();
  }

  deselect(): boolean {
    return this.selection.deselect();
  }

  invertSelection(): boolean {
    return this.selection.invert();
  }

  featherSelection(radiusPx: number): boolean {
    return this.selection.feather(radiusPx);
  }

  applySelectionShape(
    draw: (context: OffscreenCanvasRenderingContext2D) => void,
    mode: SelectMode = "replace",
  ): boolean {
    return this.selection.applyShape(draw, mode);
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

  /** Merges a layer into the one below it, keeping the merged result undoable. */
  mergeDown(id: string): boolean {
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
    };

    const restorePixels = () => {
      lowerContext.putImageData(before, 0, 0);
      markLayerDirty(lower);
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
  }

  private pushHistory(entry: HistoryEntry): void {
    this.history?.push(entry);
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
