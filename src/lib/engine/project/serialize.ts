import { zipSync } from "fflate";
import type { ZipOptions } from "fflate";
import type { Document, Layer } from "../document";
import {
  compositeDocument,
  createCompositeBuffers,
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
  const composite = new OffscreenCanvas(doc.width, doc.height);
  const compositeContext = composite.getContext("2d");
  if (!compositeContext) {
    throw new Error("Could not create a thumbnail canvas.");
  }

  const buffers = createCompositeBuffers(doc.width, doc.height);
  if (!buffers) {
    throw new Error("Could not create a thumbnail canvas.");
  }

  compositeDocument(doc, compositeContext, buffers);

  const scale = Math.min(
    1,
    maxSize / Math.max(doc.width, doc.height),
  );
  const width = Math.max(1, Math.round(doc.width * scale));
  const height = Math.max(1, Math.round(doc.height * scale));

  const thumbnail = new OffscreenCanvas(width, height);
  const thumbnailContext = thumbnail.getContext("2d");
  if (!thumbnailContext) {
    throw new Error("Could not create a thumbnail canvas.");
  }

  thumbnailContext.imageSmoothingEnabled = true;
  thumbnailContext.imageSmoothingQuality = "low";
  thumbnailContext.drawImage(composite, 0, 0, width, height);

  const blob = await thumbnail.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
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
  const files: Record<string, [Uint8Array, ZipOptions]> = {};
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
    return zipSync(files, { level: 6 });
  } catch (error) {
    throw new Error(`Could not pack the project: ${messageOf(error)}`);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
