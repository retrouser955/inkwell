import { BrushEngine } from "$lib/engine/brush";
import { getBrushPreset } from "$lib/engine/brushes/presets";
import { Document } from "$lib/engine/document";
import { Eyedropper } from "$lib/engine/eyedropper";
import type { SampledColor } from "$lib/engine/eyedropper";
import { History } from "$lib/engine/history";
import { ViewportInput } from "$lib/engine/input";
import { markLayerDirty } from "$lib/engine/layer";
import type { Layer } from "$lib/engine/layer";
import { Canvas2DRenderer } from "$lib/engine/renderer";
import { SelectTool } from "$lib/engine/selection/selectTool";
import { TransformTool } from "$lib/engine/selection/transform";
import { Viewport } from "$lib/engine/viewport";

const PREFIX = "[eyedropper self-test]";
const SIZE = 64;
const BASE_COLOR = { r: 200, g: 100, b: 50 };
const TOP_COLOR = { r: 51, g: 51, b: 51 };
const MULTIPLIED = { r: 120, g: 60, b: 30 };
const ALPHA_COLOR = { r: 200, g: 100, b: 50, a: 128 };
const CHANGED_COLOR = { r: 10, g: 220, b: 30 };

interface SelfTestResult {
  passed: number;
  failed: number;
}

interface ExpectedColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

/**
 * Dev-only check for the eyedropper sampler and the press-and-hold / fast
 * stroke gesture split: composite sampling, alpha averaging, clamped corners,
 * recompositing, and stroke cancellation without history.
 */
export async function runEyedropperSelfTest(): Promise<SelfTestResult> {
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

  const doc = new Document(SIZE, SIZE);
  const canvas = globalThis.document.createElement("canvas");
  const renderer = new Canvas2DRenderer(canvas, doc, new Viewport());
  const eyedropper = new Eyedropper();

  const background = doc.layers[0];
  background.visible = false;

  const base = doc.layers[1];
  const baseContext = base.canvas.getContext("2d");
  if (!baseContext) {
    report(false, "base layer context");
    renderer.destroy();
    doc.dispose();
    return { passed, failed };
  }

  baseContext.clearRect(0, 0, SIZE, SIZE);
  baseContext.fillStyle = `rgb(${BASE_COLOR.r}, ${BASE_COLOR.g}, ${BASE_COLOR.b})`;
  baseContext.fillRect(0, 0, SIZE, SIZE);

  // A 50% alpha patch with the same RGB as the base.
  baseContext.clearRect(42, 42, 6, 6);
  baseContext.fillStyle = "rgba(200, 100, 50, 0.5)";
  baseContext.fillRect(42, 42, 6, 6);
  markLayerDirty(base);

  const top = doc.addLayer(base.id);
  if (!top) {
    report(false, "top layer added");
    renderer.destroy();
    doc.dispose();
    return { passed, failed };
  }

  top.blend = "multiply";
  top.opacity = 0.5;
  const topContext = top.canvas.getContext("2d");
  if (!topContext) {
    report(false, "top layer context");
    renderer.destroy();
    doc.dispose();
    return { passed, failed };
  }

  topContext.fillStyle = `rgb(${TOP_COLOR.r}, ${TOP_COLOR.g}, ${TOP_COLOR.b})`;
  topContext.fillRect(2, 2, 8, 8);
  markLayerDirty(top);

  doc.setActive(base.id);
  checkSample(
    report,
    eyedropper,
    doc,
    renderer,
    "layer source at the base",
    20,
    20,
    1,
    "layer",
    BASE_COLOR,
    1,
  );

  doc.setActive(top.id);
  checkSample(
    report,
    eyedropper,
    doc,
    renderer,
    "layer source on the top layer",
    6,
    6,
    1,
    "layer",
    TOP_COLOR,
    1,
  );

  doc.setActive(base.id);

  checkSample(
    report,
    eyedropper,
    doc,
    renderer,
    "flattened base color",
    20,
    20,
    1,
    "all",
    BASE_COLOR,
    1,
  );

  checkSample(
    report,
    eyedropper,
    doc,
    renderer,
    "flattened multiply at 50% opacity",
    6,
    6,
    1,
    "all",
    MULTIPLIED,
    1,
  );

  checkSample(
    report,
    eyedropper,
    doc,
    renderer,
    "50% alpha un-premultiplied RGB",
    45,
    45,
    1,
    "layer",
    ALPHA_COLOR,
    2,
  );

  checkSample(
    report,
    eyedropper,
    doc,
    renderer,
    "50% alpha in the composite",
    45,
    45,
    1,
    "all",
    ALPHA_COLOR,
    2,
  );

  checkSample(
    report,
    eyedropper,
    doc,
    renderer,
    "size 9 clamped at the top-left corner",
    -8,
    -8,
    9,
    "all",
    BASE_COLOR,
    1,
  );

  checkSample(
    report,
    eyedropper,
    doc,
    renderer,
    "size 9 clamped at the bottom-right corner",
    SIZE + 8,
    SIZE + 8,
    9,
    "all",
    BASE_COLOR,
    1,
  );

  baseContext.fillStyle = `rgb(${CHANGED_COLOR.r}, ${CHANGED_COLOR.g}, ${CHANGED_COLOR.b})`;
  baseContext.fillRect(28, 28, 6, 6);
  markLayerDirty(base);

  checkSample(
    report,
    eyedropper,
    doc,
    renderer,
    "composite refreshes after a document change",
    31,
    31,
    1,
    "all",
    CHANGED_COLOR,
    1,
  );

  const loupe = eyedropper.getLoupePixels(31, 31);
  report(
    loupe.width === 11 &&
      loupe.height === 11 &&
      loupe.data.length === 11 * 11 * 4,
    `loupe image is 11x11 (${loupe.width}x${loupe.height})`,
  );

  renderer.destroy();
  doc.dispose();

  await checkHoldGestures(report);

  console.log(
    `${PREFIX} ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${passed} checks)`,
  );

  return { passed, failed };
}

/**
 * Simulates real pointer events on a visible-layout, transparent canvas to
 * check the 450 ms hold conversion and that fast strokes stay normal strokes.
 */
async function checkHoldGestures(
  report: (ok: boolean, label: string) => void,
): Promise<void> {
  const canvas = globalThis.document.createElement("canvas");
  canvas.width = 200;
  canvas.height = 200;
  canvas.style.position = "fixed";
  canvas.style.left = "0";
  canvas.style.top = "0";
  canvas.style.width = "200px";
  canvas.style.height = "200px";
  canvas.style.opacity = "0";
  canvas.style.pointerEvents = "none";
  canvas.setAttribute("aria-hidden", "true");
  globalThis.document.body.appendChild(canvas);

  const doc = new Document(SIZE, SIZE);
  const viewport = new Viewport();
  const history = new History(doc, () => {});
  const brush = new BrushEngine(
    doc,
    getBrushPreset("dip-pen"),
    history,
    () => {},
    () => {},
  );
  brush.size = 6;
  brush.opacity = 1;
  brush.color = { r: 0, g: 0, b: 0 };
  brush.mode = "brush";

  const selectTool = new SelectTool(doc, viewport, () => {});
  const transformTool = new TransformTool(doc, viewport, () => {});
  const input = new ViewportInput(
    canvas,
    viewport,
    brush,
    history,
    selectTool,
    transformTool,
    () => {},
    () => {},
    () => {},
  );
  input.holdToPick = true;
  input.barrelButtonPicks = false;

  let holdPicks = 0;
  let appliedCount = 0;
  input.onHoldToPick = () => {
    holdPicks++;
  };
  input.eyedropper = {
    sample: () => ({ r: 12, g: 34, b: 56, a: 255 }),
    hover: () => {},
    apply: () => {
      appliedCount++;
    },
    cancel: () => {},
  };

  const dispatch = (type: string, x: number, y: number): void => {
    canvas.dispatchEvent(
      new PointerEvent(type, {
        pointerId: 1,
        pointerType: "pen",
        isPrimary: true,
        clientX: x,
        clientY: y,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        pressure: 0.8,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  const startHash = hashLayer(doc.activeLayer);

  dispatch("pointerdown", 20, 20);
  await delay(520);
  report(holdPicks === 1, "500 ms hold enters the eyedropper");
  report(!history.canUndo, "held stroke leaves history unchanged");
  report(
    hashLayer(doc.activeLayer) === startHash,
    "held stroke leaves no mark on the layer",
  );
  dispatch("pointerup", 20, 20);
  report(appliedCount === 1, "held press applies one pick on release");

  // A fast stroke moves past the 6 px threshold and commits normally.
  dispatch("pointerdown", 10, 10);
  dispatch("pointermove", 30, 30);
  dispatch("pointerup", 30, 30);
  report(history.canUndo, "fast stroke commits a history entry");
  report(
    hashLayer(doc.activeLayer) !== startHash,
    "fast stroke leaves ink",
  );

  const picksAfterFast = holdPicks;
  await delay(500);
  report(
    holdPicks === picksAfterFast,
    "fast stroke never converts after the hold delay",
  );
  report(history.undo(), "fast stroke undo succeeds");
  report(!history.canUndo, "fast stroke has exactly one history entry");
  report(
    hashLayer(doc.activeLayer) === startHash,
    "fast stroke undo restores the layer",
  );

  // A quick tap is shorter than the hold window and must stay a normal dot.
  dispatch("pointerdown", 40, 40);
  dispatch("pointerup", 40, 40);
  report(history.canUndo, "quick dot commits a stroke");
  report(holdPicks === picksAfterFast, "quick dot never turns into a pick");
  history.undo();

  input.destroy();
  doc.dispose();
  canvas.remove();
}

function hashLayer(layer: Layer): number {
  const context = layer.canvas.getContext("2d");
  if (!context) return 0;

  const data = context.getImageData(
    0,
    0,
    layer.canvas.width,
    layer.canvas.height,
  ).data;
  let hash = 2166136261;

  for (let index = 0; index < data.length; index++) {
    hash = Math.imul(hash ^ data[index], 16777619);
  }
  return hash >>> 0;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function checkSample(
  report: (ok: boolean, label: string) => void,
  eyedropper: Eyedropper,
  doc: Document,
  renderer: Canvas2DRenderer,
  label: string,
  docX: number,
  docY: number,
  size: 1 | 3 | 5 | 9,
  source: "all" | "layer",
  expected: ExpectedColor,
  tolerance: number,
): void {
  checkColor(
    report,
    label,
    eyedropper.sample(doc, renderer, docX, docY, size, source),
    expected,
    tolerance,
  );
}

function checkColor(
  report: (ok: boolean, label: string) => void,
  label: string,
  actual: SampledColor | null,
  expected: ExpectedColor,
  tolerance: number,
): void {
  if (!actual) {
    report(false, `${label} (returned null)`);
    return;
  }

  const alpha = expected.a ?? 255;
  const ok =
    Math.abs(actual.r - expected.r) <= tolerance &&
    Math.abs(actual.g - expected.g) <= tolerance &&
    Math.abs(actual.b - expected.b) <= tolerance &&
    Math.abs(actual.a - alpha) <= tolerance;

  report(
    ok,
    `${label} = (${actual.r}, ${actual.g}, ${actual.b}, ${actual.a})`,
  );
}
