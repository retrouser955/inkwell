import { unzipSync } from "fflate";
import { Document, MAX_LAYERS } from "$lib/engine/document";
import type { Layer } from "$lib/engine/layer";
import { loadFromBytes } from "$lib/engine/project/deserialize";
import { validateManifest } from "$lib/engine/project/format";
import type { Manifest, ManifestLayer } from "$lib/engine/project/format";
import {
  encodeLayerPng,
  saveToBytes,
} from "$lib/engine/project/serialize";

const SIZE = 64;
const THUMBNAIL_MAX_SIZE = 320;
const PREFIX = "[project self-test]";
const META = {
  id: "project-self-test",
  name: "Self Test",
  createdAt: "2026-01-02T03:04:05.000Z",
};

interface SelfTestResult {
  passed: number;
  failed: number;
}

/**
 * Dev-only round trip check: build a document with varied layer properties,
 * save it to zip bytes, load it back, and compare every property and pixel.
 * Runs on an isolated document so it never touches the user's work.
 */
export async function runProjectSelfTest(): Promise<SelfTestResult> {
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
    checkManifestValidation(report);

    const doc = buildDocument();
    const original = snapshot(doc);

    const cached = await encodeLayerPng(doc.layers[1]);
    const cachedAgain = await encodeLayerPng(doc.layers[1]);
    report(cached === cachedAgain, "layer PNG cache reused");

    const bytes = await saveToBytes(doc, META);
    report(bytes.length > 0, "save to bytes");

    const files = unzipSync(bytes);
    const manifestEntry = files["manifest.json"];
    report(manifestEntry !== undefined, "manifest in zip");

    const thumbnail = files["thumbnail.png"];
    report(
      thumbnail !== undefined && hasPngSignature(thumbnail),
      "thumbnail in zip",
    );

    if (thumbnail) {
      const bitmap = await decodePng(thumbnail);
      if (bitmap) {
        report(
          bitmap.width > 0 &&
            bitmap.height > 0 &&
            bitmap.width <= THUMBNAIL_MAX_SIZE &&
            bitmap.height <= THUMBNAIL_MAX_SIZE,
          "thumbnail size",
        );
        bitmap.close();
      } else {
        report(false, "thumbnail decodes");
      }
    }

    if (manifestEntry) {
      let saved: Manifest | null = null;
      try {
        const text = new TextDecoder().decode(manifestEntry);
        saved = validateManifest(JSON.parse(text));
      } catch (error) {
        report(false, `saved manifest (${messageOf(error)})`);
      }

      if (saved) {
        report(saved.layers.length === doc.layers.length, "manifest layer count");
        report(
          saved.layers.every(
            (layer, index) => layer.id === doc.layers[index].id,
          ),
          "manifest bottom-to-top order",
        );
        report(
          saved.activeLayerId === doc.activeLayerId,
          "manifest active layer",
        );
        report(
          !Number.isNaN(Date.parse(saved.modifiedAt)),
          "manifest modifiedAt is a date",
        );
      }
    }

    const loaded = await loadFromBytes(bytes);
    report(loaded.doc !== doc, "load builds a new document");
    report(
      loaded.doc.width === doc.width && loaded.doc.height === doc.height,
      "document size",
    );
    report(
      loaded.meta.id === META.id &&
        loaded.meta.name === META.name &&
        loaded.meta.createdAt === META.createdAt,
      "metadata preserved",
    );
    report(
      loaded.doc.layers.length === doc.layers.length,
      "layer count preserved",
    );
    report(
      loaded.doc.activeLayerId === doc.activeLayerId,
      "active layer preserved",
    );

    for (let i = 0; i < doc.layers.length; i++) {
      const before = doc.layers[i];
      const after = loaded.doc.layers[i];
      report(
        sameProperties(before, after),
        `layer ${i} properties (${before.name})`,
      );
      report(
        hashLayer(before) === hashLayer(after),
        `layer ${i} pixels (${before.name})`,
      );
    }

    report(snapshot(loaded.doc) === original, "full snapshot matches");

    const added = loaded.doc.addLayer();
    report(
      added !== null &&
        new Set(loaded.doc.layers.map((layer) => layer.id)).size ===
          loaded.doc.layers.length,
      "new layer id is unique after load",
    );
    report(
      added !== null &&
        new Set(loaded.doc.layers.map((layer) => layer.name)).size ===
          loaded.doc.layers.length,
      "new layer name is unique after load",
    );
  } catch (error) {
    report(false, `unexpected failure (${messageOf(error)})`);
  }

  console.log(
    `${PREFIX} ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${passed} checks)`,
  );

  return { passed, failed };
}

function buildDocument(): Document {
  const doc = new Document(SIZE, SIZE);
  const background = doc.layers[0];
  const middle = doc.layers[1];
  const top = doc.addLayer();
  if (!top) throw new Error("Could not add the top test layer.");

  fill(background, "#f4f1ea");
  fillRect(background, "#3355aa", 8, 8, 24, 24);

  strokeSquares(middle, "#dd3322", 6, 10, 12, 4);
  fillRect(middle, "#f0a020", 6, 40, 28, 12);

  strokeSquares(top, "#22aa55", 8, 34, 9, 3);
  fillRect(top, "#8833cc", 12, 8, 16, 18);

  doc.updateLayer(background.id, { locked: true });
  doc.updateLayer(middle.id, {
    name: "Ink Wash",
    blend: "multiply",
    opacity: 0.62,
    alphaLock: true,
  });
  doc.updateLayer(top.id, {
    name: "Highlight",
    blend: "screen",
    opacity: 0.35,
    visible: false,
    clipped: true,
  });
  doc.setActive(middle.id);

  return doc;
}

function checkManifestValidation(report: (ok: boolean, label: string) => void): void {
  const base = sampleManifest();
  const layer = base.layers[0];

  report(accepts(base), "valid manifest accepted");
  report(rejects({ ...base, version: 2 }), "newer version rejected");
  report(rejects({ ...base, app: "other" }), "wrong app rejected");
  report(rejects({ ...base, width: 32 }), "too-small size rejected");
  report(rejects({ ...base, height: 9000 }), "too-large size rejected");
  report(rejects({ ...base, width: 100.5 }), "fractional size rejected");
  report(
    rejects({ ...base, layers: [layer, { ...layer }] }),
    "duplicate layer ids rejected",
  );
  report(
    rejects({
      ...base,
      layers: Array.from({ length: MAX_LAYERS + 1 }, (_, index) =>
        makeLayer(`extra-${index}`),
      ),
    }),
    "layer cap rejected",
  );
  report(
    rejects({ ...base, layers: [{ ...layer, blend: "glow" }] }),
    "unknown blend rejected",
  );
  report(
    rejects({ ...base, layers: [{ ...layer, opacity: 1.5 }] }),
    "out-of-range opacity rejected",
  );
  report(
    rejects({ ...base, layers: [{ ...layer, file: "../evil.png" }] }),
    "unexpected layer file rejected",
  );
  report(
    rejects({ ...base, activeLayerId: "missing" }),
    "missing active layer rejected",
  );
  report(
    rejects({ ...base, layers: [{ ...layer, visible: "yes" }] }),
    "wrong property type rejected",
  );
}

function sampleManifest(): Manifest {
  return {
    version: 1,
    app: "inkwell",
    id: "sample",
    name: "Sample",
    width: SIZE,
    height: SIZE,
    createdAt: "2026-01-01T00:00:00.000Z",
    modifiedAt: "2026-01-01T00:00:00.000Z",
    activeLayerId: "layer-0",
    layers: [makeLayer("layer-0")],
  };
}

function makeLayer(id: string): ManifestLayer {
  return {
    id,
    name: "Background",
    visible: true,
    locked: false,
    alphaLock: false,
    opacity: 1,
    blend: "normal",
    clipped: false,
    file: `layers/${id}.png`,
  };
}

function accepts(value: unknown): boolean {
  try {
    validateManifest(value);
    return true;
  } catch {
    return false;
  }
}

function rejects(value: unknown): boolean {
  return !accepts(value);
}

function snapshot(doc: Document): string {
  const layers = doc.layers.map((layer) => ({
    id: layer.id,
    name: layer.name,
    visible: layer.visible,
    locked: layer.locked,
    alphaLock: layer.alphaLock,
    clipped: layer.clipped,
    opacity: layer.opacity,
    blend: layer.blend,
    hash: hashLayer(layer),
  }));

  return JSON.stringify({ active: doc.activeLayerId, layers });
}

function sameProperties(a: Layer, b: Layer): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.visible === b.visible &&
    a.locked === b.locked &&
    a.alphaLock === b.alphaLock &&
    a.clipped === b.clipped &&
    a.opacity === b.opacity &&
    a.blend === b.blend
  );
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

/** Opaque square stamps in a line, so saved pixels keep exact alpha. */
function strokeSquares(
  layer: Layer,
  color: string,
  x: number,
  y: number,
  count: number,
  step: number,
): void {
  const size = 4;
  for (let i = 0; i < count; i++) {
    fillRect(layer, color, x + i * step, y + i * step, size, size);
  }
}

function fill(layer: Layer, color: string): void {
  fillRect(layer, color, 0, 0, SIZE, SIZE);
}

function fillRect(
  layer: Layer,
  color: string,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const context = layer.canvas.getContext("2d");
  if (!context) return;
  context.globalAlpha = 1;
  context.globalCompositeOperation = "source-over";
  context.fillStyle = color;
  context.fillRect(x, y, width, height);
}

function hasPngSignature(bytes: Uint8Array): boolean {
  return (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

async function decodePng(bytes: Uint8Array): Promise<ImageBitmap | null> {
  const data = new Uint8Array(bytes.byteLength);
  data.set(bytes);

  try {
    return await createImageBitmap(new Blob([data], { type: "image/png" }));
  } catch {
    return null;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
