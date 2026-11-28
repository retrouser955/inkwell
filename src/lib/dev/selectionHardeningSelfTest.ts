import { Document } from "$lib/engine/document";
import { History } from "$lib/engine/history";
import { BrushEngine } from "$lib/engine/brush";
import { getBrushPreset } from "$lib/engine/brushes/presets";
import { Viewport } from "$lib/engine/viewport";
import { TransformTool } from "$lib/engine/selection/transform";
import type { TransformFrame } from "$lib/engine/selection/transform";
import type { Selection } from "$lib/engine/selection/selection";

const PREFIX = "[selection hardening self-test]";
const PERF_PREFIX = "[selection hardening perf]";
const TEST_SIZE = 96;
const PERF_SIZE = 4096;
const PERF_BUDGET_MS = 150;

interface SelfTestResult {
  passed: number;
  failed: number;
}

interface TestCase {
  label: string;
  setup: (document: Document) => void;
  run: (document: Document) => void;
}

/**
 * Dev-only checks that selection pixel edits, mask edits, transforms, flips,
 * and layer deletion all undo and redo cleanly. Also covers refusals, clamping,
 * missing-layer cancellation, document disposal, and repeated-cycle memory.
 */
export function runSelectionHardeningSelfTest(): SelfTestResult {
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

  checkOperation(report, "clear", (document) => {
    paint(document, "#e24a3b", 12, 12, 40, 30);
    selectRect(document, 16, 16, 24, 18);
  }, (document) => {
    document.clearSelection();
  });

  checkOperation(report, "fill", (document) => {
    selectRect(document, 16, 16, 24, 18);
  }, (document) => {
    document.fillSelection("#3b7be2");
  });

  checkOperation(report, "cut", (document) => {
    paint(document, "#e2a53b", 12, 12, 40, 30);
    selectRect(document, 16, 16, 24, 18);
  }, (document) => {
    document.cutSelection();
  });

  checkOperation(report, "paste", (document) => {
    paint(document, "#4ad17a", 12, 12, 40, 30);
    selectRect(document, 16, 16, 24, 18);
    document.copySelection();
  }, (document) => {
    document.pasteClipboard(48, 48);
    document.cancelTransform();
  });

  checkOperation(report, "duplicate to layer", (document) => {
    paint(document, "#c84ad1", 12, 12, 40, 30);
    selectRect(document, 16, 16, 24, 18);
  }, (document) => {
    document.duplicateToNewLayer();
  });

  checkOperation(report, "transform move/scale/rotate", (document) => {
    paint(document, "#e2d33b", 12, 12, 40, 30);
    selectRect(document, 16, 16, 32, 24);
  }, (document) => {
    if (!document.beginTransform() || !document.floatingSelection) return;
    const floating = document.floatingSelection;
    floating.applyLocalScale(
      2,
      2,
      floating.width * 0.5,
      floating.height * 0.5,
    );
    floating.applyLocalRotation((37 * Math.PI) / 180);
    floating.translate(6, 4);
    document.markTransformChanged();
    document.commitTransform();
  });

  checkOperation(report, "invert", (document) => {
    selectRect(document, 20, 20, 36, 24);
  }, (document) => {
    document.invertSelection();
  });

  checkOperation(report, "select all", (document) => {
    selectRect(document, 20, 20, 36, 24);
  }, (document) => {
    document.selectAll();
  });

  checkOperation(report, "feather", (document) => {
    selectRect(document, 20, 20, 36, 24);
  }, (document) => {
    document.featherSelection(4);
  });

  checkOperation(report, "flipDocument with selection", (document) => {
    paint(document, "#7a4ae2", 8, 10, 52, 34);
    selectRect(document, 20, 20, 36, 24);
  }, (document) => {
    document.flipDocument("h");
  });

  checkOperation(report, "delete selected layer", (document) => {
    paint(document, "#e24a9b", 12, 12, 40, 30);
    selectRect(document, 16, 16, 24, 18);
  }, (document) => {
    document.removeLayer(document.activeLayer.id);
  });

  checkRefusals(report);
  checkMissingLayerCancel(report);
  checkTransformClamp(report);
  checkFlippedRotation(report);
  checkDocumentSwitch(report);
  checkMemoryCycles(report);

  console.log(
    `${PREFIX} ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${passed} checks)`,
  );

  return { passed, failed };
}

/**
 * Measures the hot selection operations on a 4096x4096 document. Uses warm-up
 * calls so first-use shader/tip compilation is not counted as steady state.
 */
export function runSelectionPerformanceTest(): void {
  console.log(`${PERF_PREFIX} starting 4096x4096`);

  const document = new Document(PERF_SIZE, PERF_SIZE);
  const history = new History(document, () => {});

  // Warm up filter/outline/tip paths.
  document.selectAll();
  document.featherSelection(1);
  document.deselect();

  measure("select all", () => document.selectAll());
  measure("invert", () => document.invertSelection());

  document.selectAll();
  measure("feather 30", () => document.featherSelection(30));
  measure("outline", () => document.selection.getOutline());

  document.selectAll();
  const brush = new BrushEngine(
    document,
    getBrushPreset("dip-pen"),
    history,
    () => {},
    () => {},
  );
  brush.size = 80;
  brush.opacity = 1;
  // Warm the tip mask/tint path without timing it.
  brush.begin(1200, 2200, 1, 0, 0);
  brush.extend(1250, 2200, 1, 0, 0);
  brush.end();
  measure("stroke inside selection", () => {
    brush.begin(1600, 2000, 1, 0, 0);
    brush.extend(1680, 2000, 1, 0, 0);
    brush.end();
  });

  const memory = readMemory();
  if (memory) {
    console.log(
      `${PERF_PREFIX} heap ${(memory.used / 1024 / 1024).toFixed(1)} MiB`,
    );
  }
  document.dispose();
}

function checkOperation(
  report: (ok: boolean, label: string) => void,
  label: string,
  setup: (document: Document) => void,
  run: (document: Document) => void,
): void {
  const document = new Document(TEST_SIZE, TEST_SIZE);
  const history = new History(document, () => {});
  setup(document);

  const start = snapshot(document);
  run(document);
  const post = snapshot(document);

  report(post !== start, `${label} changes state`);
  const undone = history.undo();
  report(undone && snapshot(document) === start, `${label} undo`);
  const redone = history.redo();
  report(redone && snapshot(document) === post, `${label} redo`);

  document.dispose();
}

function checkRefusals(
  report: (ok: boolean, label: string) => void,
): void {
  for (const state of ["locked", "hidden"] as const) {
    const document = new Document(64, 64);
    new History(document, () => {});
    paint(document, "#dd5544", 10, 10, 30, 30);
    selectRect(document, 14, 14, 20, 20);
    if (state === "locked") {
      document.updateLayer(document.activeLayer.id, { locked: true });
    } else {
      document.updateLayer(document.activeLayer.id, { visible: false });
    }

    const notices: string[] = [];
    document.onNotice((message) => notices.push(message));
    const before = snapshot(document);

    const results = [
      document.clearSelection(),
      document.fillSelection("#00ff00"),
      document.cutSelection(),
      document.beginTransform(),
    ];
    const refused = results.every((result) => result === false);
    const unchanged = snapshot(document) === before;
    report(
      refused && unchanged && notices.length === 4,
      `${state} layer refuses clear/fill/cut/transform`,
    );
    document.dispose();
  }
}

function checkMissingLayerCancel(
  report: (ok: boolean, label: string) => void,
): void {
  const document = new Document(64, 64);
  const history = new History(document, () => {});
  paint(document, "#33aa66", 10, 10, 30, 30);
  selectRect(document, 14, 14, 20, 20);
  document.beginTransform();
  const floating = document.floatingSelection;
  if (!floating) {
    report(false, "missing-layer cancel setup");
    document.dispose();
    return;
  }

  report(
    !history.undo() && document.floatingSelection !== null,
    "undo cannot delete a layer while its transform is floating",
  );

  const floatingCanvas = floating.canvas;
  const index = document.layers.findIndex(
    (layer) => layer.id === floating.layerId,
  );
  document.layers.splice(index, 1);

  let threw = false;
  try {
    document.cancelTransform();
  } catch {
    threw = true;
  }
  report(
    !threw &&
      document.floatingSelection === null &&
      floatingCanvas.width === 1 &&
      floatingCanvas.height === 1,
    "cancel is safe when the transform layer disappears",
  );
  document.dispose();
}

function checkTransformClamp(
  report: (ok: boolean, label: string) => void,
): void {
  const document = new Document(64, 64);
  new History(document, () => {});
  paint(document, "#ddaa22", 40, 40, 20, 20);
  selectRect(document, 44, 44, 16, 16);
  document.beginTransform();
  document.floatingSelection?.translate(40, 40);
  document.markTransformChanged();
  document.commitTransform();

  const bounds = document.selection.bounds;
  const inside =
    bounds === null ||
    (bounds.x >= 0 &&
      bounds.y >= 0 &&
      bounds.x + bounds.w <= 64 &&
      bounds.y + bounds.h <= 64);
  report(inside, "transform commit clamps selection bounds to the document");
  report(
    document.layers.every(
      (layer) => layer.canvas.width === 64 && layer.canvas.height === 64,
    ),
    "transform commit leaves layer sizes unchanged",
  );
  document.dispose();
}

function checkFlippedRotation(
  report: (ok: boolean, label: string) => void,
): void {
  for (const axis of ["none", "h", "v"] as const) {
    const document = new Document(TEST_SIZE, TEST_SIZE);
    new History(document, () => {});
    paint(document, "#4488aa", 20, 20, 40, 30);
    selectRect(document, 24, 24, 32, 24);

    if (!document.beginTransform()) {
      report(false, `${axis} flip rotation setup`);
      document.dispose();
      continue;
    }

    const viewport = new Viewport();
    viewport.fit(TEST_SIZE, TEST_SIZE, 400, 400, 20);
    const tool = new TransformTool(document, viewport, () => {});
    if (axis !== "none") tool.flip(axis);

    const floating = document.floatingSelection;
    if (!floating) {
      report(false, `${axis} flip rotation floating selection`);
      document.dispose();
      continue;
    }

    floating.frame.update(floating, viewport);
    const before = rotateHandleAngle(floating.frame);
    const startX = floating.frame.rotateX;
    const startY = floating.frame.rotateY;
    const centerX = floating.frame.centerX;
    const centerY = floating.frame.centerY;
    const radius = Math.hypot(startX - centerX, startY - centerY);

    const grabbed = tool.begin(startX, startY);
    const drag = (30 * Math.PI) / 180;
    const endAngle = Math.atan2(startY - centerY, startX - centerX) + drag;
    tool.move(
      centerX + Math.cos(endAngle) * radius,
      centerY + Math.sin(endAngle) * radius,
    );
    tool.endDrag();

    floating.frame.update(floating, viewport);
    const turned = normalizeAngle(rotateHandleAngle(floating.frame) - before);
    const degrees = ((turned * 180) / Math.PI).toFixed(1);
    report(
      grabbed && Math.abs(turned - drag) < 0.02,
      `${axis} flip: a clockwise drag turns the box clockwise (${degrees}°)`,
    );
    document.cancelTransform();
    document.dispose();
  }
}

function rotateHandleAngle(frame: TransformFrame): number {
  return Math.atan2(
    frame.rotateY - frame.centerY,
    frame.rotateX - frame.centerX,
  );
}

function normalizeAngle(angle: number): number {
  let value = angle;
  while (value > Math.PI) value -= Math.PI * 2;
  while (value < -Math.PI) value += Math.PI * 2;
  return value;
}

function checkDocumentSwitch(
  report: (ok: boolean, label: string) => void,
): void {
  const first = new Document(64, 64);
  new History(first, () => {});
  paint(first, "#44aadd", 10, 10, 30, 30);
  selectRect(first, 14, 14, 20, 20);
  first.beginTransform();
  const firstMask = first.selection.mask;
  const floatingCanvas = first.floatingSelection?.canvas ?? null;
  first.dispose();

  report(
    firstMask.width === 1 &&
      firstMask.height === 1 &&
      first.selection.bounds === null,
    "dispose releases the selection mask",
  );
  report(
    first.floatingSelection === null &&
      (floatingCanvas === null ||
        (floatingCanvas.width === 1 && floatingCanvas.height === 1)),
    "dispose releases a floating transform",
  );
  report(
    first.layers.length === 0,
    "dispose clears the old document layers",
  );

  const second = new Document(32, 32);
  report(
    second.selection.isEmpty() &&
      second.selection.mask.width === 32 &&
      second.selection.mask.height === 32 &&
      second.floatingSelection === null,
    "new document starts with a fresh empty selection",
  );
  second.dispose();
}

function checkMemoryCycles(
  report: (ok: boolean, label: string) => void,
): void {
  const document = new Document(512, 512);
  paint(document, "#66cc88", 20, 20, 200, 200);
  selectRect(document, 20, 20, 200, 200);
  const internals = document.selection as unknown as {
    temp: OffscreenCanvas;
  };
  const mask = document.selection.mask;
  const temp = internals.temp;
  const memory = readMemory();
  const startHeap = memory?.used ?? 0;

  let disposed = true;
  for (let i = 0; i < 10; i++) {
    document.selection.deselect(false);
    document.selection.applyShape(
      (context) => context.fillRect(20, 20, 200, 200),
      "replace",
      false,
    );
    document.beginTransform();
    const floating = document.floatingSelection;
    if (!floating) {
      disposed = false;
      break;
    }
    const canvas = floating.canvas;
    document.cancelTransform();
    if (canvas.width !== 1 || canvas.height !== 1) disposed = false;
  }

  report(disposed, "repeated select/transform cycles dispose floating canvases");

  let commitDisposed = true;
  for (let i = 0; i < 5; i++) {
    document.selection.deselect(false);
    document.selection.applyShape(
      (context) => context.fillRect(20, 20, 200, 200),
      "replace",
      false,
    );
    document.beginTransform();
    const floating = document.floatingSelection;
    if (!floating) {
      commitDisposed = false;
      break;
    }
    const canvas = floating.canvas;
    floating.translate(1, 0);
    document.markTransformChanged();
    document.commitTransform();
    if (canvas.width !== 1 || canvas.height !== 1) commitDisposed = false;
  }

  report(commitDisposed, "commit disposes floating canvases");
  report(
    document.selection.mask === mask && internals.temp === temp,
    "repeated cycles reuse the selection mask and scratch canvas",
  );

  const afterMemory = readMemory();
  if (memory && afterMemory) {
    const growth = afterMemory.used - startHeap;
    console.log(
      `${PREFIX} heap growth ${(growth / 1024 / 1024).toFixed(1)} MiB over 10 cycles`,
    );
    report(
      growth < 32 * 1024 * 1024,
      "repeated cancel cycles do not steadily grow the heap",
    );
  } else {
    console.log(`${PREFIX} heap measurement unavailable`);
  }

  document.dispose();
}

function measure(label: string, run: () => void): void {
  const start = performance.now();
  run();
  const elapsed = performance.now() - start;
  const status =
    elapsed <= PERF_BUDGET_MS ? "PASS" : "WARN over 150ms";
  console.log(
    `${PERF_PREFIX} ${label} ${elapsed.toFixed(1)}ms ${status}`,
  );
}

function snapshot(document: Document): string {
  const layers = document.layers.map((layer) => ({
    id: layer.id,
    hash: hashCanvas(layer.canvas),
  }));
  return JSON.stringify({
    active: document.activeLayerId,
    layers,
    mask: hashSelection(document.selection),
    bounds: document.selection.bounds,
  });
}

function hashCanvas(canvas: OffscreenCanvas): number {
  const context = canvas.getContext("2d");
  if (!context) return -1;
  const data = context.getImageData(
    0,
    0,
    canvas.width,
    canvas.height,
  ).data;
  let hash = 2166136261 | 0;
  for (let i = 0; i < data.length; i++) {
    hash = Math.imul(hash ^ data[i], 16777619);
  }
  return hash >>> 0;
}

function hashSelection(selection: Selection): number {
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

function paint(
  document: Document,
  color: string,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const context = document.activeLayer.canvas.getContext("2d");
  if (!context) return;
  context.fillStyle = color;
  context.fillRect(x, y, width, height);
}

function selectRect(
  document: Document,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  document.applySelectionShape((context) => {
    context.fillRect(x, y, width, height);
  }, "replace");
}

function readMemory(): { used: number } | null {
  const candidate = performance as unknown as {
    memory?: { usedJSHeapSize?: number };
  };
  const used = candidate.memory?.usedJSHeapSize;
  return typeof used === "number" ? { used } : null;
}
