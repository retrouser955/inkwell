import type { Document } from "./document";
import {
  compositeDocument,
  createCompositeBuffers,
  releaseCanvas,
} from "./renderer";

export type ImageBackground = "white" | "transparent";

/** Flattens the visible layers at full document size into a PNG. */
export function exportPng(
  doc: Document,
  background: ImageBackground,
): Promise<Uint8Array> {
  return renderImage(doc, "image/png", background === "white");
}

/** Flattens the visible layers at full document size into a white JPG. */
export function exportJpg(
  doc: Document,
  quality: number,
): Promise<Uint8Array> {
  const clamped = Math.min(1, Math.max(0.5, quality));
  return renderImage(doc, "image/jpeg", true, clamped);
}

async function renderImage(
  doc: Document,
  type: "image/png" | "image/jpeg",
  whiteBackground: boolean,
  quality?: number,
): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(doc.width, doc.height);
  const buffers = createCompositeBuffers(doc.width, doc.height);
  try {
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Could not create an export canvas.");
    }
    if (!buffers) {
      throw new Error("Could not create an export canvas.");
    }

    compositeDocument(
      doc,
      context,
      buffers,
      whiteBackground ? "#ffffff" : null,
    );
    buffers.dispose();

    const blob = await canvas.convertToBlob({ type, quality });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    buffers?.dispose();
    releaseCanvas(canvas);
  }
}
