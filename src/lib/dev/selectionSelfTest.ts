import { Document } from "$lib/engine/document";
import { History } from "$lib/engine/history";
import type { Selection } from "$lib/engine/selection/selection";

const WIDTH = 64;
const HEIGHT = 64;
const PREFIX = "[selection self-test]";

interface SelfTestResult {
  passed: number;
  failed: number;
}

interface Step {
  label: string;
  run: () => void;
}

/**
 * Dev-only check of the selection mask: combine modes, invert, invert undo,
 * wand tolerance/contiguity, outline tracing, feather, and document flips.
 * Runs on isolated documents so it never touches the user's work.
 */
export function runSelectionSelfTest(): SelfTestResult {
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

  checkCombineAndUndo(report);
  checkMagicWand(report);
  checkCompositeWand(report);
  checkOutline(report);
  checkFeather(report);
  checkDocumentFlip(report);

  console.log(
    `${PREFIX} ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${passed} checks)`,
  );

  return { passed, failed };
}

function checkCombineAndUndo(
  report: (ok: boolean, label: string) => void,
): void {
  const doc = new Document(WIDTH, HEIGHT);
  const history = new History(doc, () => {});
  const selection = doc.selection;

  const hashes: number[] = [hashMask(selection)];

  const steps: Step[] = [
    {
      label: "select rectangle",
      run: () =>
        doc.applySelectionShape((context) => {
          context.fillRect(8, 8, 32, 24);
        }, "replace"),
    },
    {
      label: "add ellipse",
      run: () =>
        doc.applySelectionShape((context) => {
          context.beginPath();
          context.ellipse(40, 32, 12, 10, 0, 0, Math.PI * 2);
          context.fill();
        }, "add"),
    },
    {
      label: "subtract smaller rectangle",
      run: () =>
        doc.applySelectionShape((context) => {
          context.fillRect(14, 14, 8, 8);
        }, "subtract"),
    },
    {
      label: "intersect rectangle",
      run: () =>
        doc.applySelectionShape((context) => {
          context.fillRect(0, 0, 48, 40);
        }, "intersect"),
    },
    {
      label: "invert",
      run: () => doc.invertSelection(),
    },
    {
      label: "deselect",
      run: () => doc.deselect(),
    },
  ];

  for (const step of steps) {
    const previous = hashes[hashes.length - 1];
    step.run();
    const next = hashMask(selection);
    hashes.push(next);
    report(next !== previous, `${step.label} changes the mask`);
  }

  report(selection.isEmpty(), "deselect leaves an empty selection");

  for (let i = steps.length - 1; i >= 0; i--) {
    const undone = history.undo();
    report(
      undone && hashMask(selection) === hashes[i],
      `${steps[i].label} undo restores the mask hash`,
    );
  }

  report(
    selection.isEmpty() && hashMask(selection) === hashes[0],
    "undoing every step restores the empty selection",
  );

  for (let i = 0; i < steps.length; i++) {
    const redone = history.redo();
    report(
      redone && hashMask(selection) === hashes[i + 1],
      `${steps[i].label} redo restores the mask hash`,
    );
  }

  report(selection.isEmpty(), "redo replays the final deselect");

  // Bounds checks on a fresh selection so later steps cannot mask mistakes.
  const boundsDoc = new Document(WIDTH, HEIGHT);
  new History(boundsDoc, () => {});
  boundsDoc.applySelectionShape((context) => {
    context.fillRect(8, 8, 32, 24);
  }, "replace");
  const bounds = boundsDoc.selection.bounds;
  report(
    bounds !== null &&
      bounds.x === 8 &&
      bounds.y === 8 &&
      bounds.w === 32 &&
      bounds.h === 24,
    "rectangle bounds are tight",
  );

  boundsDoc.applySelectionShape((context) => {
    context.fillRect(14, 14, 8, 8);
  }, "subtract");
  const holed = boundsDoc.selection.bounds;
  report(
    holed !== null &&
      holed.x === 8 &&
      holed.y === 8 &&
      holed.w === 32 &&
      holed.h === 24,
    "subtracting an interior rect keeps the outer bounds",
  );
  report(
    alphaAt(boundsDoc.selection, 18, 18) === 0,
    "subtract clears the requested pixels",
  );
}

function checkMagicWand(
  report: (ok: boolean, label: string) => void,
): void {
  const doc = new Document(WIDTH, HEIGHT);
  const history = new History(doc, () => {});
  const layer = doc.activeLayer;
  const context = layer.canvas.getContext("2d");
  if (!context) {
    report(false, "wand layer context");
    return;
  }

  context.fillStyle = "#646464";
  context.fillRect(0, 0, WIDTH / 2, HEIGHT);
  context.fillStyle = "#828282";
  context.fillRect(WIDTH / 2, 0, WIDTH / 2, HEIGHT);

  const zero = doc.magicWand(5, 32, 0, true, "replace", "layer");
  report(zero, "tolerance 0 wand selects the seed color");
  report(
    alphaAt(doc.selection, 5, 32) === 255 &&
      alphaAt(doc.selection, 40, 32) === 0,
    "tolerance 0 leaves the 30-level-neighbour color unselected",
  );
  const zeroHash = hashMask(doc.selection);
  const zeroBounds = doc.selection.bounds;
  report(
    zeroBounds !== null &&
      zeroBounds.x === 0 &&
      zeroBounds.y === 0 &&
      zeroBounds.w === WIDTH / 2 &&
      zeroBounds.h === HEIGHT,
    "tolerance 0 bounds cover only the left half",
  );

  const wide = doc.magicWand(5, 32, 40, true, "replace", "layer");
  report(wide, "tolerance 40 wand selects both similar colors");
  report(
    alphaAt(doc.selection, 40, 32) === 255,
    "tolerance 40 includes the neighbouring color",
  );
  const wideBounds = doc.selection.bounds;
  report(
    wideBounds !== null &&
      wideBounds.x === 0 &&
      wideBounds.y === 0 &&
      wideBounds.w === WIDTH &&
      wideBounds.h === HEIGHT,
    "tolerance 40 bounds cover the whole two-color layer",
  );

  report(
    history.undo() && hashMask(doc.selection) === zeroHash,
    "wand undo restores the tolerance 0 mask",
  );

  // Islands of one color separated by the other must stay separate when
  // contiguous, and merge when non-contiguous.
  const island = new Document(WIDTH, HEIGHT);
  new History(island, () => {});
  const islandLayer = island.activeLayer;
  const islandContext = islandLayer.canvas.getContext("2d");
  if (!islandContext) {
    report(false, "island layer context");
    return;
  }
  islandContext.fillStyle = "#646464";
  islandContext.fillRect(0, 0, 20, 20);
  islandContext.fillRect(40, 40, 20, 20);
  islandContext.fillStyle = "#828282";
  islandContext.fillRect(20, 0, 20, 64);
  island.magicWand(5, 5, 0, true, "replace", "layer");
  report(
    alphaAt(island.selection, 45, 45) === 0,
    "contiguous wand does not cross the divider",
  );
  island.magicWand(5, 5, 0, false, "replace", "layer");
  report(
    alphaAt(island.selection, 45, 45) === 255,
    "non-contiguous wand selects the matching island",
  );
}

function checkCompositeWand(
  report: (ok: boolean, label: string) => void,
): void {
  const doc = new Document(WIDTH, HEIGHT);
  new History(doc, () => {});
  const selection = doc.selection;

  // The default document has an opaque white background and a transparent
  // active layer, so a composite sample must see white, not transparency.
  const selected = doc.magicWand(30, 30, 0, true, "replace", "composite");
  report(selected, "composite wand samples the flattened visible layers");
  report(
    alphaAt(selection, 0, 0) === 255 && alphaAt(selection, 63, 63) === 255,
    "composite wand selects the white background",
  );
  report(
    selection.bounds !== null &&
      selection.bounds.x === 0 &&
      selection.bounds.y === 0 &&
      selection.bounds.w === WIDTH &&
      selection.bounds.h === HEIGHT,
    "composite wand bounds cover the whole white background",
  );
}

function checkOutline(
  report: (ok: boolean, label: string) => void,
): void {
  const doc = new Document(WIDTH, HEIGHT);
  new History(doc, () => {});
  const selection = doc.selection;

  doc.applySelectionShape((context) => {
    context.fillRect(12, 12, 20, 16);
  }, "replace");

  const outline = selection.getOutline();
  report(outline.length > 0, "outline has segments");
  report(
    outline.length % 4 === 0,
    "outline is a flat list of (x1, y1, x2, y2) segments",
  );
  report(
    selection.getOutline() === outline,
    "outline is cached until the mask version changes",
  );
  report(outlineIsClosed(outline), "outline segments form closed loops");

  doc.deselect();
  report(selection.getOutline().length === 0, "outline clears with the mask");

  doc.applySelectionShape((context) => {
    context.fillRect(12, 12, 20, 16);
  }, "replace");
  report(
    selection.getOutline().length > 0 &&
      selection.getOutline() !== outline,
    "outline rebuilds after a mask change",
  );
}

function checkFeather(
  report: (ok: boolean, label: string) => void,
): void {
  const doc = new Document(WIDTH, HEIGHT);
  new History(doc, () => {});
  const selection = doc.selection;

  doc.applySelectionShape((context) => {
    context.fillRect(16, 16, 24, 24);
  }, "replace");

  const feathered = doc.featherSelection(2);
  const bounds = selection.bounds;
  report(feathered && bounds !== null, "feather produces a mask");
  report(
    bounds !== null && bounds.x < 16 && bounds.y < 16,
    "feather grows the bounds past the old edge",
  );
  report(
    alphaAt(selection, 28, 28) === 255,
    "feather keeps the interior fully selected",
  );
  report(
    alphaAt(selection, 15, 28) > 0 && alphaAt(selection, 15, 28) < 255,
    "feather creates a soft edge pixel",
  );
}

function checkDocumentFlip(
  report: (ok: boolean, label: string) => void,
): void {
  const width = 64;
  const height = 48;
  const doc = new Document(width, height);
  const history = new History(doc, () => {});
  const selection = doc.selection;

  doc.applySelectionShape((context) => {
    context.fillRect(4, 6, 10, 8);
  }, "replace");

  const originalHash = hashMask(selection);
  const originalBounds = selection.bounds;

  doc.flipDocument("h");
  const flippedBounds = selection.bounds;
  report(
    flippedBounds !== null &&
      flippedBounds.x === width - (4 + 10) &&
      flippedBounds.y === 6 &&
      flippedBounds.w === 10 &&
      flippedBounds.h === 8,
    "flipDocument mirrors the selection bounds",
  );
  report(
    alphaAt(selection, 52, 10) === 255 &&
      alphaAt(selection, 4, 10) === 0,
    "flipDocument mirrors the selection pixels",
  );

  report(
    history.undo() &&
      hashMask(selection) === originalHash &&
      selection.bounds?.x === originalBounds?.x,
    "flip undo restores the selection mask",
  );
}

function hashMask(selection: Selection): number {
  const context = selection.mask.getContext("2d");
  if (!context) return -1;

  const data = context.getImageData(
    0,
    0,
    selection.width,
    selection.height,
  ).data;
  let hash = 2166136261 | 0;
  for (let i = 3; i < data.length; i += 4) {
    hash = Math.imul(hash ^ data[i], 16777619);
  }
  return hash >>> 0;
}

function alphaAt(selection: Selection, x: number, y: number): number {
  const context = selection.mask.getContext("2d");
  if (!context) return -1;
  return context.getImageData(x, y, 1, 1).data[3];
}

function outlineIsClosed(outline: Float32Array): boolean {
  if (outline.length === 0) return false;

  const degree = new Map<string, number>();
  for (let i = 0; i < outline.length; i += 4) {
    const start = `${outline[i].toFixed(4)},${outline[i + 1].toFixed(4)}`;
    const end = `${outline[i + 2].toFixed(4)},${outline[i + 3].toFixed(4)}`;
    degree.set(start, (degree.get(start) ?? 0) + 1);
    degree.set(end, (degree.get(end) ?? 0) + 1);
  }

  for (const count of degree.values()) {
    if (count % 2 !== 0) return false;
  }
  return true;
}
