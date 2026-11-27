import { Document } from "$lib/engine/document";
import type { Layer } from "$lib/engine/layer";
import { History } from "$lib/engine/history";

const SIZE = 64;
const PREFIX = "[layer self-test]";

interface Step {
  label: string;
  run: () => void;
}

interface SelfTestResult {
  passed: number;
  failed: number;
}

/**
 * Dev-only check that every layer operation restores the exact layer list and
 * pixels through undo, then replays through redo. Runs on an isolated document
 * so it never touches the user's work.
 */
export function runLayerSelfTest(): SelfTestResult {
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

  const document = new Document(SIZE, SIZE);
  const background = document.layers[0];
  const base = document.layers[1];

  fill(background, "#f4f1ea");
  fillRect(background, "#3355aa", 8, 8, 24, 24);
  eraseRect(background, 26, 26, 20, 20, 0.5);

  fillRect(base, "#dd3322", 12, 16, 28, 20);
  fillRect(base, "#22aa55", 20, 8, 12, 12);
  fillRect(base, "rgba(40, 120, 210, 0.45)", 4, 36, 30, 20);

  const history = new History(document, () => {});

  let added: Layer | null = null;
  let copy: Layer | null = null;

  const steps: Step[] = [
    {
      label: "rename",
      run: () => document.updateLayer(base.id, { name: "Ink" }),
    },
    {
      label: "opacity",
      run: () => document.updateLayer(base.id, { opacity: 0.5 }),
    },
    {
      label: "blend",
      run: () => document.updateLayer(base.id, { blend: "multiply" }),
    },
    {
      label: "add",
      run: () => {
        added = document.addLayer();
      },
    },
    {
      label: "duplicate",
      run: () => {
        copy = document.duplicateLayer(base.id);
      },
    },
    {
      label: "clear",
      run: () => {
        if (copy) document.clearLayer(copy.id);
      },
    },
    {
      label: "reorder",
      run: () => {
        if (copy) document.moveLayer(copy.id, 0);
      },
    },
    {
      label: "merge down",
      run: () => document.mergeDown(base.id),
    },
    {
      label: "delete",
      run: () => {
        if (added) document.removeLayer(added.id);
      },
    },
  ];

  const before: string[] = [];
  const after: string[] = [];

  for (const step of steps) {
    before.push(snapshot(document));
    step.run();
    after.push(snapshot(document));
    report(before[before.length - 1] !== after[after.length - 1], `${step.label} apply`);
  }

  const finalState = after[after.length - 1];

  for (let i = steps.length - 1; i >= 0; i--) {
    const undone = history.undo();
    report(undone && snapshot(document) === before[i], `${steps[i].label} undo`);
  }

  report(snapshot(document) === before[0], "initial state restored");

  for (let i = 0; i < steps.length; i++) {
    const redone = history.redo();
    report(redone && snapshot(document) === after[i], `${steps[i].label} redo`);
  }

  report(snapshot(document) === finalState, "final state replayed");

  console.log(
    `${PREFIX} ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${passed} checks)`,
  );

  return { passed, failed };
}

function snapshot(document: Document): string {
  const layers = document.layers.map((layer) => ({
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

  return JSON.stringify({ active: document.activeLayerId, layers });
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

function eraseRect(
  layer: Layer,
  x: number,
  y: number,
  width: number,
  height: number,
  alpha: number,
): void {
  const context = layer.canvas.getContext("2d");
  if (!context) return;
  context.save();
  context.globalAlpha = alpha;
  context.globalCompositeOperation = "destination-out";
  context.fillStyle = "#000000";
  context.fillRect(x, y, width, height);
  context.restore();
}
