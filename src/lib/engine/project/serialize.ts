import { zip, zipSync } from "fflate";
import type { AsyncZipOptions } from "fflate";
import type { Document, Layer } from "../document";
import {
  compositeDocument,
  createCompositeBuffers,
  releaseCanvas,
} from "../renderer";
import {
  MANIFEST_APP,
  MANIFEST_FILE,
  MANIFEST_VERSION,
  THUMBNAIL_FILE,
  layerFilePath,
  validateManifest,
} from "./format";
import type { Manifest, ManifestLayer } from "./format";

export interface SaveMeta {
  id: string;
  name: string;
  createdAt: string;
  modifiedAt?: string;
}

interface CachedPng {
  version: number;
  bytes: Uint8Array;
}

const THUMBNAIL_MAX_SIZE = 320;

const pngCache = new WeakMap<Layer, CachedPng>();

interface CachedThumbnail {
  signature: number;
  bytes: Uint8Array;
}

const thumbnailCache = new WeakMap<Document, CachedThumbnail>();
const FNV_OFFSET_BASIS = 2166136261 | 0;
const FNV_PRIME = 16777619;

/**
 * Encodes a layer to PNG bytes, reusing the cached encoding while the layer's
 * dirty version is unchanged. Layers are encoded one at a time.
 */
export async function encodeLayerPng(layer: Layer): Promise<Uint8Array> {
  const cached = pngCache.get(layer);
  if (cached && cached.version === layer.dirtyVersion) {
    return cached.bytes;
  }

  // Defensive for canvases created outside createLayer(): convertToBlob
  // requires an existing rendering context.
  if (!layer.canvas.getContext("2d")) {
    throw new Error("Could not create a 2D context for the layer.");
  }

  const blob = await layer.canvas.convertToBlob({ type: "image/png" });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  pngCache.set(layer, { version: layer.dirtyVersion, bytes });
  return bytes;
}

/**
 * Flattens the document through the renderer's composite (no viewport or
 * shadow) and scales it down to `maxSize` on the longest edge.
 */
export async function makeThumbnail(
  doc: Document,
  maxSize = THUMBNAIL_MAX_SIZE,
): Promise<Uint8Array> {
  // Saves call saveToBytes (which embeds a thumbnail) and then ask for the
  // gallery thumbnail again. Cache the encoded bytes per document state so
  // the layer stack is only flattened and encoded once.
  const signature = thumbnailSignature(doc);
  const cacheable = maxSize === THUMBNAIL_MAX_SIZE;
  if (cacheable) {
    const cached = thumbnailCache.get(doc);
    if (cached && cached.signature === signature) return cached.bytes;
  }

  const gpuThumbnail =
    doc.compositeThumbnailProvider === null
      ? null
      : doc.compositeThumbnailProvider(maxSize);
  if (gpuThumbnail) {
    const blob = await gpuThumbnail.convertToBlob({ type: "image/png" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (cacheable) thumbnailCache.set(doc, { signature, bytes });
    return bytes;
  }

  let composite: OffscreenCanvas | null = null;
  let ownsComposite = false;
  let thumbnail: OffscreenCanvas | null = null;
  try {
    const provided =
      doc.compositeCanvasProvider === null
        ? null
        : doc.compositeCanvasProvider();
    if (
      provided &&
      provided.width === doc.width &&
      provided.height === doc.height
    ) {
      composite = provided;
    } else {
      ownsComposite = true;
      composite = new OffscreenCanvas(doc.width, doc.height);
      const compositeContext = composite.getContext("2d");
      if (!compositeContext) {
        throw new Error("Could not create a thumbnail canvas.");
      }

      const buffers = createCompositeBuffers(doc.width, doc.height);
      if (!buffers) {
        throw new Error("Could not create a thumbnail canvas.");
      }

      try {
        compositeDocument(doc, compositeContext, buffers);
      } finally {
        buffers.dispose();
      }
    }

    const scale = Math.min(
      1,
      maxSize / Math.max(doc.width, doc.height),
    );
    const width = Math.max(1, Math.round(doc.width * scale));
    const height = Math.max(1, Math.round(doc.height * scale));

    thumbnail = new OffscreenCanvas(width, height);
    const thumbnailContext = thumbnail.getContext("2d");
    if (!thumbnailContext) {
      throw new Error("Could not create a thumbnail canvas.");
    }

    thumbnailContext.imageSmoothingEnabled = true;
    thumbnailContext.imageSmoothingQuality = "low";
    thumbnailContext.drawImage(composite, 0, 0, width, height);

    const blob = await thumbnail.convertToBlob({ type: "image/png" });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (cacheable) thumbnailCache.set(doc, { signature, bytes });
    return bytes;
  } finally {
    if (ownsComposite) releaseCanvas(composite);
    releaseCanvas(thumbnail);
  }
}

/** Hashes every layer property and pixel version the flattened stack reads. */
function thumbnailSignature(doc: Document): number {
  let hash = FNV_OFFSET_BASIS;
  const hashNumber = (value: number): void => {
    hash = Math.imul(hash ^ value, FNV_PRIME);
  };
  const hashString = (value: string): void => {
    for (let i = 0; i < value.length; i++) {
      hash = Math.imul(hash ^ value.charCodeAt(i), FNV_PRIME);
    }
  };

  hashNumber(doc.width);
  hashNumber(doc.height);
  hashNumber(doc.transformVersion);
  const layers = doc.layers;
  hashNumber(layers.length);
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    hashString(layer.id);
    hashNumber(layer.dirtyVersion);
    hashNumber(layer.visible ? 1 : 0);
    hashNumber(layer.clipped ? 1 : 0);
    hashNumber(Math.round(layer.opacity * 1000));
    hashString(layer.blend);
  }
  const floating = doc.floatingSelection;
  hashString(floating ? floating.layerId : "");
  return hash;
}

/**
 * Packs the document into a .inkwell zip in memory. Layer PNGs and the
 * thumbnail are stored uncompressed because PNG is already compressed; only
 * the manifest is deflated.
 */
export async function saveToBytes(
  doc: Document,
  meta: SaveMeta,
): Promise<Uint8Array> {
  const files: Record<string, [Uint8Array, AsyncZipOptions]> = {};
  const layers: ManifestLayer[] = [];

  for (const layer of doc.layers) {
    let bytes: Uint8Array;
    try {
      bytes = await encodeLayerPng(layer);
    } catch (error) {
      throw new Error(
        `Could not encode layer "${layer.name}": ${messageOf(error)}`,
      );
    }

    const file = layerFilePath(layer.id);
    files[file] = [bytes, { level: 0 }];
    layers.push({
      id: layer.id,
      name: layer.name,
      visible: layer.visible,
      locked: layer.locked,
      alphaLock: layer.alphaLock,
      opacity: layer.opacity,
      blend: layer.blend,
      clipped: layer.clipped,
      file,
    });
  }

  const manifest: Manifest = {
    version: MANIFEST_VERSION,
    app: MANIFEST_APP,
    id: meta.id,
    name: meta.name,
    width: doc.width,
    height: doc.height,
    createdAt: meta.createdAt,
    modifiedAt: meta.modifiedAt ?? new Date().toISOString(),
    activeLayerId: doc.activeLayerId,
    layers,
  };

  // Never write a file this build would refuse to load.
  validateManifest(manifest);

  files[MANIFEST_FILE] = [
    new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
    { level: 6 },
  ];

  try {
    files[THUMBNAIL_FILE] = [await makeThumbnail(doc), { level: 0 }];
  } catch (error) {
    throw new Error(`Could not build the thumbnail: ${messageOf(error)}`);
  }

  try {
    return await packZip(files);
  } catch (error) {
    throw new Error(`Could not pack the project: ${messageOf(error)}`);
  }
}

/**
 * Packs the archive in fflate's worker so autosaves do not block the main
 * thread. Cached layer PNG buffers are copied rather than consumed so they
 * stay reusable; when workers are unavailable or fail, fall back to the
 * synchronous packer.
 */
async function packZip(
  files: Record<string, [Uint8Array, AsyncZipOptions]>,
): Promise<Uint8Array> {
  if (typeof Worker === "undefined") {
    return zipSync(files, { level: 6 });
  }
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      zip(files, { level: 6 }, (error, data) => {
        if (error) reject(error);
        else resolve(data);
      });
    });
  } catch (error) {
    console.warn(
      "[project] Async zip failed, packing synchronously instead:",
      error,
    );
    return zipSync(files, { level: 6 });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
