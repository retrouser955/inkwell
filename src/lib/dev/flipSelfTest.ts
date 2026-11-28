import { Document } from "$lib/engine/document";
import { History, StrokeEntry } from "$lib/engine/history";
import type { Rect } from "$lib/engine/history";
import { markLayerDirty } from "$lib/engine/layer";
import type { Layer } from "$lib/engine/layer";

const WIDTH = 64;
const HEIGHT = 48;
const PREFIX = "[flip self-test]";
const TRANSPARENT = 0;

interface SelfTestResult {
  passed: number;
  failed: number;
}

/**
 * Dev-only check that pixel flips are exact mirrors, that a double flip is the
 * identity, and that flip entries interleave correctly with stroke entries in
 * the undo stack. Runs on isolated documents.
 */
export function runFlipSelfTest(): SelfTestResult {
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

  checkDoubleFlip(report);
  checkPixelMovement(report);
  checkUndoRedo(report);
  checkStrokeBeforeFlip(report);
  checkStrokeAfterFlip(report);
  checkLayerFlip(report);

  console.log(
    `${PREFIX} ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${passed} checks)`,
  );

  return { passed, failed };
}

function checkDoubleFlip(
  report: (ok: boolean, label: string) => void,
): void {
  const horizontal = createTestDocument();
  const horizontalOriginal = hashDocument(horizontal);
  horizontal.flipDocument("h");
  const horizontalOnce = hashDocument(horizontal);
  report(horizontalOnce !== horizontalOriginal, "h flip changes pixels");
  horizontal.flipDocument("h");
  report(
    hashDocument(horizontal) === horizontalOriginal,
    "flipDocument('h') twice equals the original",
  );

  const vertical = createTestDocument();
  const verticalOriginal = hashDocument(vertical);
  vertical.flipDocument("v");
  const verticalOnce = hashDocument(vertical);
  report(verticalOnce !== verticalOriginal, "v flip changes pixels");
  vertical.flipDocument("v");
  report(
    hashDocument(vertical) === verticalOriginal,
    "flipDocument('v') twice equals the original",
  );
}

function checkPixelMovement(
  report: (ok: boolean, label: string) => void,
): void {
  const doc = new Document(WIDTH, HEIGHT);
  const layer = doc.layers[1];
  const sourceX = 5;
  const sourceY = 7;

  fillRect(layer, "#ff8800", sourceX, sourceY, 1, 1);
  const sourcePixel = readPixel(layer, sourceX, sourceY);

  doc.flipDocument("h");
  report(
    readPixel(layer, WIDTH - 1 - sourceX, sourceY) === sourcePixel,
    "h flip moves (x, y) to (width - 1 - x, y)",
  );
  report(
    readPixel(layer, sourceX, sourceY) === TRANSPARENT,
    "h flip clears the source pixel",
  );

  doc.flipDocument("h");
  doc.flipDocument("v");
  report(
    readPixel(layer, sourceX, HEIGHT - 1 - sourceY) === sourcePixel,
    "v flip moves (x, y) to (x, height - 1 - y)",
  );
  report(
    readPixel(layer, sourceX, sourceY) === TRANSPARENT,
    "v flip clears the source pixel",
  );
}

function checkUndoRedo(
  report: (ok: boolean, label: string) => void,
): void {
  const doc = createTestDocument();
  const history = new History(doc, () => {});
  const original = hashDocument(doc);

  doc.flipDocument("h");
  const flipped = hashDocument(doc);

  report(
    history.undo() && hashDocument(doc) === original,
    "undo restores the original pixels",
  );
  report(
    history.redo() && hashDocument(doc) === flipped,
    "redo restores the flipped pixels",
  );
}

function checkStrokeBeforeFlip(
  report: (ok: boolean, label: string) => void,
): void {
  const doc = createTestDocument();
  const history = new History(doc, () => {});
  const original = hashDocument(doc);

  paintStroke(doc, history, doc.layers[1], {
    x: 14,
    y: 36,
    width: 8,
    height: 6,
  });
  const stroked = hashDocument(doc);

  doc.flipDocument("h");
  const flipped = hashDocument(doc);

  report(
    history.undo() && hashDocument(doc) === stroked,
    "undo of a flip after a stroke restores the stroked state",
  );
  report(
    history.undo() && hashDocument(doc) === original,
    "undo of a stroke drawn before a flip restores the original",
  );
  report(
    history.redo() && hashDocument(doc) === stroked,
    "redo of a stroke drawn before a flip",
  );
  report(
    history.redo() && hashDocument(doc) === flipped,
    "redo of a flip after a stroke",
  );
}

function checkStrokeAfterFlip(
  report: (ok: boolean, label: string) => void,
): void {
  const doc = createTestDocument();
  const history = new History(doc, () => {});
  const original = hashDocument(doc);

  doc.flipDocument("h");
  const flipped = hashDocument(doc);

  paintStroke(doc, history, doc.layers[1], {
    x: 22,
    y: 8,
    width: 10,
    height: 7,
  });
  const painted = hashDocument(doc);

  report(
    history.undo() && hashDocument(doc) === flipped,
    "stroke drawn after a flip undoes to the flipped state",
  );
  report(
    history.undo() && hashDocument(doc) === original,
    "undoing that flip restores the original",
  );
  report(
    history.redo() && hashDocument(doc) === flipped,
    "redo of the flip before the later stroke",
  );
  report(
    history.redo() && hashDocument(doc) === painted,
    "redo of the stroke drawn after a flip",
  );
}

function checkLayerFlip(
  report: (ok: boolean, label: string) => void,
): void {
  const doc = createTestDocument();
  const history = new History(doc, () => {});
  const background = doc.layers[0];
  const top = doc.layers[1];
  const backgroundBefore = hashLayer(background);
  const topBefore = hashLayer(top);

  const flipped = doc.flipLayer(top.id, "h");
  report(
    flipped && hashLayer(top) !== topBefore,
    "flipLayer changes its layer",
  );
  report(
    hashLayer(background) === backgroundBefore,
    "flipLayer leaves other layers unchanged",
  );
  report(
    history.undo() && hashLayer(top) === topBefore,
    "flipLayer undo restores the layer",
  );

  const lockedDoc = createTestDocument();
  const lockedTop = lockedDoc.layers[1];
  lockedDoc.updateLayer(lockedTop.id, { locked: true });
  const lockedBefore = hashDocument(lockedDoc);
  report(
    !lockedDoc.flipLayer(lockedTop.id, "v") &&
      hashDocument(lockedDoc) === lockedBefore,
    "locked layer flip is refused",
  );
  report(
    lockedDoc.flipDocument("h") && hashDocument(lockedDoc) !== lockedBefore,
    "flipDocument flips a locked layer",
  );

  const activeDoc = createTestDocument();
  const activeBefore = hashDocument(activeDoc);
  activeDoc.strokeActive = true;
  report(
    !activeDoc.flipDocument("h") &&
      !activeDoc.flipLayer(activeDoc.layers[1].id, "h") &&
      hashDocument(activeDoc) === activeBefore,
    "flips are ignored while a stroke is in progress",
  );
  activeDoc.strokeActive = false;
}

function createTestDocument(): Document {
  const doc = new Document(WIDTH, HEIGHT);
  const background = doc.layers[0];
  const ink = doc.layers[1];

  fillRect(background, "#f4f1ea", 0, 0, WIDTH, HEIGHT);
  fillRect(background, "#3355aa", 4, 6, 10, 14);
  fillRect(background, "#cc5522", 40, 30, 16, 8);

  fillRect(ink, "#dd3322", 12, 10, 9, 7);
  fillRect(ink, "#22aa55", 34, 20, 6, 18);
  fillRect(ink, "rgba(40, 120, 210, 0.6)", 20, 32, 22, 5);

  return doc;
}

function paintStroke(
  doc: Document,
  history: History,
  layer: Layer,
  rect: Rect,
): void {
  const context = layer.canvas.getContext("2d");
  if (!context) return;

  const before = context.getImageData(
    rect.x,
    rect.y,
    rect.width,
    rect.height,
  );
  fillRect(
    layer,
    "#221133",
    rect.x,
    rect.y,
    rect.width,
    rect.height,
  );
  const after = context.getImageData(
    rect.x,
    rect.y,
    rect.width,
    rect.height,
  );

  markLayerDirty(layer);
  history.push(new StrokeEntry(doc, layer.id, rect, before, after));
}

function hashDocument(doc: Document): number {
  let hash = 2166136261 | 0;

  for (const layer of doc.layers) {
    const context = layer.canvas.getContext("2d");
    if (!context) return -1;

    const data = context.getImageData(
      0,
      0,
      layer.canvas.width,
      layer.canvas.height,
    ).data;
    for (let i = 0; i < data.length; i++) {
      hash = Math.imul(hash ^ data[i], 16777619);
    }
  }

  return hash >>> 0;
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

function readPixel(layer: Layer, x: number, y: number): number {
  const context = layer.canvas.getContext("2d");
  if (!context) return -1;

  const data = context.getImageData(x, y, 1, 1).data;
  return (
    ((data[0] << 24) |
      (data[1] << 16) |
      (data[2] << 8) |
      data[3]) >>>
    0
  );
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
  context.save();
  context.globalAlpha = 1;
  context.globalCompositeOperation = "source-over";
  context.fillStyle = color;
  context.fillRect(x, y, width, height);
  context.restore();
}
