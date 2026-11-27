import { unzipSync } from "fflate";
import { Document } from "../document";
import type { DocumentLayerInit } from "../document";
import { MANIFEST_FILE, validateManifest } from "./format";
import type { Manifest } from "./format";

export interface LoadedProject {
  doc: Document;
  meta: Manifest;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];

/**
 * Unpacks a .inkwell zip entirely in memory and builds a brand-new Document.
 * The currently open document is never touched. Every failure throws an Error
 * with a message that is safe to show to the user.
 */
export async function loadFromBytes(
  bytes: Uint8Array,
): Promise<LoadedProject> {
  const files = unzipOrThrow(bytes);
  const manifest = readManifest(files);
  const layers: DocumentLayerInit[] = [];

  for (const layer of manifest.layers) {
    const entry = files[layer.file];
    if (!entry || entry.length === 0) {
      throw new Error(
        `The project is missing the image for layer "${layer.name}".`,
      );
    }

    const bitmap = await decodeLayerPng(entry, layer.name);
    try {
      if (
        bitmap.width !== manifest.width ||
        bitmap.height !== manifest.height
      ) {
        throw new Error(
          `Layer "${layer.name}" is ${bitmap.width}x${bitmap.height} but ` +
            `the project is ${manifest.width}x${manifest.height}.`,
        );
      }

      const canvas = new OffscreenCanvas(manifest.width, manifest.height);
      const context = canvas.getContext("2d");
      if (!context) {
        throw new Error(
          `Could not create a canvas for layer "${layer.name}".`,
        );
      }
      context.drawImage(bitmap, 0, 0);

      layers.push({
        id: layer.id,
        name: layer.name,
        canvas,
        visible: layer.visible,
        locked: layer.locked,
        alphaLock: layer.alphaLock,
        opacity: layer.opacity,
        blend: layer.blend,
        clipped: layer.clipped,
      });
    } finally {
      bitmap.close();
    }
  }

  const doc = new Document(manifest.width, manifest.height, {
    layers,
    activeLayerId: manifest.activeLayerId,
  });

  return { doc, meta: manifest };
}

function unzipOrThrow(bytes: Uint8Array): Record<string, Uint8Array> {
  if (bytes.length === 0) {
    throw new Error("This project file is empty.");
  }

  try {
    return unzipSync(bytes);
  } catch {
    throw new Error("This file is not a valid Inkwell project (bad zip).");
  }
}

function readManifest(
  files: Record<string, Uint8Array>,
): Manifest {
  const entry = files[MANIFEST_FILE];
  if (!entry) {
    throw new Error("This file is not an Inkwell project (no manifest).");
  }

  let decoded: unknown;
  try {
    const text = new TextDecoder().decode(entry);
    decoded = JSON.parse(text);
  } catch {
    throw new Error("The project manifest is not valid JSON.");
  }

  return validateManifest(decoded);
}

async function decodeLayerPng(
  bytes: Uint8Array,
  layerName: string,
): Promise<ImageBitmap> {
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error(`Layer "${layerName}" is not a PNG image.`);
    }
  }

  // Copy into a plain ArrayBuffer so the Blob is not backed by a view.
  const data = new Uint8Array(bytes.byteLength);
  data.set(bytes);

  try {
    return await createImageBitmap(
      new Blob([data], { type: "image/png" }),
    );
  } catch {
    throw new Error(`Layer "${layerName}" could not be decoded.`);
  }
}
