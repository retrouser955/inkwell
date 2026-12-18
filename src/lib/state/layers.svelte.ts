import type { Document, LayerProperties } from "$lib/engine/document";
import { MAX_LAYERS } from "$lib/engine/document";
import type { BlendMode } from "$lib/engine/layer";

export interface LayerInfo {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  alphaLock: boolean;
  clipped: boolean;
  opacity: number;
  blend: BlendMode;
  dirtyVersion: number;
}

interface Thumbnail {
  version: number;
  canvas: OffscreenCanvas;
}

const THUMBNAIL_SIZE = 96;
const THUMBNAIL_DEBOUNCE_MS = 150;

/**
 * Rune mirror of the document's layer stack. Components read this and call its
 * methods instead of touching Document or layer canvases directly.
 */
export class LayerState {
  /** Bottom-to-top, matching the document. UI reverses it for display. */
  layers = $state.raw<LayerInfo[]>([]);
  activeLayerId = $state("");
  /** Bumped whenever a cached thumbnail is redrawn. */
  thumbnailRevision = $state(0);
  readonly maxLayers = MAX_LAYERS;
  /** Local layer metadata edits, forwarded to collaboration peers. */
  onPropertiesChanged: ((id: string, partial: LayerProperties) => void) | null =
    null;

  private document: Document | null = null;
  private unsubscribe: (() => void) | null = null;
  private readonly thumbnails = new Map<string, Thumbnail>();
  private readonly thumbnailTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private opacityPreviewBase: { id: string; opacity: number } | null = null;
  private thumbnailsWanted = false;

  get canAddLayer(): boolean {
    return this.layers.length < MAX_LAYERS;
  }

  get activeLayer(): LayerInfo | undefined {
    for (const layer of this.layers) {
      if (layer.id === this.activeLayerId) return layer;
    }
    return this.layers[this.layers.length - 1];
  }

  attach(document: Document): void {
    this.detach();

    this.document = document;
    this.unsubscribe = document.onChange(() => this.sync());
    this.sync();
  }

  detach(): void {
    if (this.unsubscribe) this.unsubscribe();
    this.unsubscribe = null;
    this.document = null;

    for (const timer of this.thumbnailTimers.values()) {
      clearTimeout(timer);
    }
    this.thumbnailTimers.clear();
    this.thumbnails.clear();
    this.layers = [];
    this.activeLayerId = "";
    this.opacityPreviewBase = null;
    this.thumbnailRevision++;
  }

  getThumbnail(id: string): OffscreenCanvas | undefined {
    return this.thumbnails.get(id)?.canvas;
  }

  /**
   * Panels with visible thumbnails enable generation; while closed, changed
   * layers are tracked only through dirtyVersion and redrawn on reopen.
   */
  setThumbnailsWanted(wanted: boolean): void {
    if (this.thumbnailsWanted === wanted) return;
    this.thumbnailsWanted = wanted;
    if (!wanted) {
      for (const timer of this.thumbnailTimers.values()) clearTimeout(timer);
      this.thumbnailTimers.clear();
      return;
    }
    if (this.document) this.syncThumbnails(this.document);
  }

  setActive(id: string): void {
    this.document?.setActive(id);
  }

  addLayer(): boolean {
    const document = this.document;
    return document !== null && document.addLayer() !== null;
  }

  duplicateLayer(id: string): boolean {
    const document = this.document;
    return document !== null && document.duplicateLayer(id) !== null;
  }

  removeLayer(id: string): boolean {
    return this.document?.removeLayer(id) ?? false;
  }

  moveLayer(id: string, index: number): boolean {
    return this.document?.moveLayer(id, index) ?? false;
  }

  updateLayer(id: string, partial: LayerProperties): boolean {
    const changed = this.document?.updateLayer(id, partial) ?? false;
    if (changed) this.onPropertiesChanged?.(id, partial);
    return changed;
  }

  clearLayer(id: string): boolean {
    return this.document?.clearLayer(id) ?? false;
  }

  mergeDown(id: string): boolean {
    return this.document?.mergeDown(id) ?? false;
  }

  flipDocument(axis: "h" | "v"): boolean {
    return this.document?.flipDocument(axis) ?? false;
  }

  flipLayer(id: string, axis: "h" | "v"): boolean {
    return this.document?.flipLayer(id, axis) ?? false;
  }

  /** Remembers the opacity so the slider can push one history entry on release. */
  beginOpacityPreview(id: string): void {
    const layer = this.layers.find((info) => info.id === id);
    this.opacityPreviewBase = layer
      ? { id, opacity: layer.opacity }
      : null;
  }

  previewOpacity(id: string, opacity: number): void {
    this.document?.previewLayer(id, { opacity: clamp01(opacity) });
  }

  commitOpacity(id: string, opacity: number): void {
    const document = this.document;
    if (!document) return;

    const base = this.opacityPreviewBase;
    this.opacityPreviewBase = null;
    if (base && base.id === id) {
      document.previewLayer(id, { opacity: base.opacity });
    }
    const clamped = clamp01(opacity);
    if (document.updateLayer(id, { opacity: clamped })) {
      this.onPropertiesChanged?.(id, { opacity: clamped });
    }
  }

  private sync(): void {
    const document = this.document;
    if (!document) return;
    if (this.isCurrent(document)) return;

    const next: LayerInfo[] = [];
    for (const layer of document.layers) {
      next.push({
        id: layer.id,
        name: layer.name,
        visible: layer.visible,
        locked: layer.locked,
        alphaLock: layer.alphaLock,
        clipped: layer.clipped,
        opacity: layer.opacity,
        blend: layer.blend,
        dirtyVersion: layer.dirtyVersion,
      });
    }

    this.layers = next;
    this.activeLayerId = document.activeLayerId;
    if (this.thumbnailsWanted) this.syncThumbnails(document);
  }

  private isCurrent(document: Document): boolean {
    const layers = document.layers;
    if (layers.length !== this.layers.length) return false;
    if (document.activeLayerId !== this.activeLayerId) return false;

    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const info = this.layers[i];
      if (
        layer.id !== info.id ||
        layer.name !== info.name ||
        layer.visible !== info.visible ||
        layer.locked !== info.locked ||
        layer.alphaLock !== info.alphaLock ||
        layer.clipped !== info.clipped ||
        layer.opacity !== info.opacity ||
        layer.blend !== info.blend ||
        layer.dirtyVersion !== info.dirtyVersion
      ) {
        return false;
      }
    }

    return true;
  }

  private syncThumbnails(document: Document): void {
    for (const layer of document.layers) {
      const cached = this.thumbnails.get(layer.id);
      if (cached && cached.version === layer.dirtyVersion) continue;
      if (this.thumbnailTimers.has(layer.id)) continue;

      if (!cached) {
        this.drawThumbnail(layer.id);
        continue;
      }

      const timer = setTimeout(() => {
        this.thumbnailTimers.delete(layer.id);
        this.drawThumbnail(layer.id);
      }, THUMBNAIL_DEBOUNCE_MS);
      this.thumbnailTimers.set(layer.id, timer);
    }

    for (const id of Array.from(this.thumbnails.keys())) {
      if (document.getLayer(id)) continue;
      this.thumbnails.delete(id);
      const timer = this.thumbnailTimers.get(id);
      if (timer !== undefined) {
        clearTimeout(timer);
        this.thumbnailTimers.delete(id);
      }
    }
  }

  private drawThumbnail(id: string): void {
    const layer = this.document?.getLayer(id);
    if (!layer) return;

    const width = layer.canvas.width;
    const height = layer.canvas.height;
    if (width <= 0 || height <= 0) return;

    const scale = Math.min(THUMBNAIL_SIZE / width, THUMBNAIL_SIZE / height);
    const thumbWidth = Math.max(1, Math.round(width * scale));
    const thumbHeight = Math.max(1, Math.round(height * scale));

    const existing = this.thumbnails.get(id);
    let canvas = existing?.canvas;
    if (
      canvas &&
      (canvas.width !== thumbWidth || canvas.height !== thumbHeight)
    ) {
      canvas.width = 1;
      canvas.height = 1;
      canvas = undefined;
    }
    if (!canvas) canvas = new OffscreenCanvas(thumbWidth, thumbHeight);
    const context = canvas.getContext("2d");
    if (!context) return;

    context.clearRect(0, 0, thumbWidth, thumbHeight);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "low";
    context.drawImage(layer.canvas, 0, 0, thumbWidth, thumbHeight);

    this.thumbnails.set(id, { version: layer.dirtyVersion, canvas });
    this.thumbnailRevision++;
  }
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export const layers = new LayerState();
