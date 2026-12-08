import { Document } from "$lib/engine/document";
import { History } from "$lib/engine/history";
import { decodeImageFile } from "$lib/engine/imageDecode";
import { fitPlacement } from "$lib/engine/importImage";
import type { Layer } from "$lib/engine/layer";

const PREFIX = "[import self-test]";
const DOC_SIZE = 512;
const LARGE_DOC_SIZE = 2048;

interface SelfTestResult {
  passed: number;
  failed: number;
}

/**
 * Dev-only check of image import: placement, transparent pixels, the history
 * entry (undo removes the layer, redo restores identical pixels), oversized
 * decode downscaling, and invalid files. Runs on isolated documents so it
 * never touches the user's work.
 */
export async function runImportSelfTest(): Promise<SelfTestResult> {
  let passed = 0;
  let failed = 0;

  function report(ok: boolean, label: string): void {
    if (ok) {
      passed++;
      console.log(`${PREFIX} PASS ${label}`);
    } else {
      failed++;
      console.error(`${PREFIX} FAIL ${label}`);
    }
  }

  console.log(`${PREFIX} starting`);

  try {
    const fit = fitPlacement(100, 100, DOC_SIZE, DOC_SIZE);
    report(
      fit.scale === 1 &&
        fit.x === (DOC_SIZE - 100) / 2 &&
        fit.y === (DOC_SIZE - 100) / 2,
      "small image is centered at scale 1",
    );

    const shrink = fitPlacement(3000, 3000, LARGE_DOC_SIZE, LARGE_DOC_SIZE);
    report(
      shrink.scale < 1 &&
        shrink.scale > 0 &&
        shrink.x === 0 &&
        shrink.y === 0,
      "large image scales to fit and centers",
    );

    await checkTransparentImport(report);
    await checkLargePhotoImport(report);
    await checkDecodeDownscale(report);
    await checkInvalidFile(report);
  } catch (error) {
    report(false, `unexpected failure (${messageOf(error)})`);
  }

  console.log(
    `${PREFIX} ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${passed} checks)`,
  );

  return { passed, failed };
}

async function checkTransparentImport(
  report: (ok: boolean, label: string) => void,
): Promise<void> {
  const blob = await renderPng(100, 100, (context) => {
    // Opaque center square, transparent margins and corners.
    context.fillStyle = "#ff0000";
    context.fillRect(20, 20, 40, 40);
  });
  const file = new File([blob], "transparent-logo.png", {
    type: "image/png",
  });

  const canvas = await decodeImageFile(file);
  report(
    canvas.width === 100 && canvas.height === 100,
    "decode keeps small image size",
  );

  const doc = new Document(DOC_SIZE, DOC_SIZE);
  const history = new History(doc, () => {});
  const beforeCount = doc.layers.length;
  const beforeHashes = doc.layers.map(hashLayer);

  const importX = (DOC_SIZE - 100) / 2;
  const importY = (DOC_SIZE - 100) / 2;
  const layer = doc.importImageAsLayer(canvas, file.name);
  report(layer !== null, "small image import returns a layer");
  if (!layer) return;

  report(doc.layers.length === beforeCount + 1, "small import adds one layer");
  report(doc.activeLayerId === layer.id, "small import activates the layer");
  report(
    layer.name === "transparent-logo",
    "layer name drops the extension",
  );

  const opaque = pixelAt(layer, importX + 40, importY + 40);
  report(
    opaque[0] > 200 &&
      opaque[1] < 40 &&
      opaque[2] < 40 &&
      opaque[3] === 255,
    "opaque pixels stay opaque",
  );

  const margin = pixelAt(layer, importX + 80, importY + 80);
  report(margin[3] === 0, "transparent margin stays transparent");
  report(pixelAt(layer, 0, 0)[3] === 0, "canvas outside the image stays clear");

  const importedHash = hashLayer(layer);

  report(history.undo(), "small import undo runs");
  report(
    doc.layers.length === beforeCount &&
      doc.layers.every((item, index) => hashLayer(item) === beforeHashes[index]),
    "undo removes the imported layer",
  );

  report(history.redo(), "small import redo runs");
  report(
    doc.layers.length === beforeCount + 1 &&
      hashLayer(doc.layers[doc.layers.length - 1]) === importedHash,
    "redo restores identical pixels",
  );

  doc.dispose();
}

async function checkLargePhotoImport(
  report: (ok: boolean, label: string) => void,
): Promise<void> {
  const blob = await renderPng(3000, 3000, (context) => {
    context.fillStyle = "#3366aa";
    context.fillRect(0, 0, 3000, 3000);
    context.fillStyle = "#ffcc33";
    context.fillRect(1000, 1000, 1000, 1000);
  });
  const file = new File([blob], "big-photo.png", { type: "image/png" });

  const canvas = await decodeImageFile(file);
  report(
    canvas.width === 3000 && canvas.height === 3000,
    "decode keeps in-limit photo size",
  );

  const doc = new Document(LARGE_DOC_SIZE, LARGE_DOC_SIZE);
  const beforeCount = doc.layers.length;
  const layer = doc.importImageAsLayer(canvas, file.name);
  report(layer !== null, "large photo import returns a layer");
  if (!layer) return;

  report(doc.layers.length === beforeCount + 1, "large photo adds one layer");
  report(layer.name === "big-photo", "large photo layer name");

  const placement = fitPlacement(3000, 3000, LARGE_DOC_SIZE, LARGE_DOC_SIZE);
  report(placement.scale < 1, "3000 px image is scaled for a 2048 document");

  const center = pixelAt(layer, LARGE_DOC_SIZE / 2, LARGE_DOC_SIZE / 2);
  report(center[3] === 255, "scaled photo reaches the document center");

  doc.dispose();
}

async function checkDecodeDownscale(
  report: (ok: boolean, label: string) => void,
): Promise<void> {
  const blob = await renderPng(10000, 120, (context) => {
    context.fillStyle = "#22aa55";
    context.fillRect(0, 0, 10000, 120);
  });
  const file = new File([blob], "wide.png", { type: "image/png" });

  const canvas = await decodeImageFile(file);
  report(
    canvas.width <= 8192 &&
      canvas.height <= 8192 &&
      canvas.width > 1 &&
      canvas.height > 1,
    "decode downscales images beyond the side limit",
  );
}

async function checkInvalidFile(
  report: (ok: boolean, label: string) => void,
): Promise<void> {
  const doc = new Document(DOC_SIZE, DOC_SIZE);
  const beforeCount = doc.layers.length;
  const broken = new File(
    [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02])],
    "broken.png",
    { type: "image/png" },
  );

  let message = "";
  try {
    await decodeImageFile(broken);
  } catch (error) {
    message = messageOf(error);
  }

  report(message === "Could not read image", "invalid file is rejected");
  report(
    doc.layers.length === beforeCount,
    "invalid file adds no layer",
  );

  doc.dispose();
}

async function renderPng(
  width: number,
  height: number,
  draw: (context: OffscreenCanvasRenderingContext2D) => void,
): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Test canvas needs a 2D context");
  draw(context);
  return canvas.convertToBlob({ type: "image/png" });
}

function pixelAt(layer: Layer, x: number, y: number): Uint8ClampedArray {
  const context = layer.canvas.getContext("2d");
  if (!context) return new Uint8ClampedArray(4);
  return context.getImageData(
    Math.max(0, Math.floor(x)),
    Math.max(0, Math.floor(y)),
    1,
    1,
  ).data;
}

function hashLayer(layer: Layer): number {
  const context = layer.canvas.getContext("2d");
  if (!context) return -1;

  const data = context.getImageData(
    0,
    0,
    layer.canvas.width,
    layer.canvas.height,
  ).data;

  let hash = 2166136261 | 0;
  for (let i = 0; i < data.length; i++) {
    hash = Math.imul(hash ^ data[i], 16777619);
  }
  return hash >>> 0;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
