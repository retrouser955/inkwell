import { BrushEngine } from "$lib/engine/brush";
import { getBrushPreset } from "$lib/engine/brushes/presets";
import type { Layer } from "$lib/engine/layer";
import { Document } from "$lib/engine/document";
import { History } from "$lib/engine/history";
import { Stabilizer } from "$lib/engine/stabilizer";
import type { StabPoint } from "$lib/engine/stabilizer";

const PREFIX = "[stabilized stroke self-test]";
const SIZE = 64;
const START_X = 8;
const START_Y = 32;
const END_X = 52;
const STEP_X = 1;

interface SelfTestResult {
  passed: number;
  failed: number;
}

/**
 * Dev-only integration check for the brush + stabilizer + history chain.
 * A rope stroke never leaves its rope, so every pixel past the touch point is
 * painted by catch-up. Undo must restore the exact transparent layer, which
 * proves the catch-up points were in the dirty rect before the snapshot.
 */
export function runStabilizedStrokeSelfTest(): SelfTestResult {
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
  const history = new History(document, () => {});
  const preset = getBrushPreset("dip-pen");
  const brush = new BrushEngine(
    document,
    preset,
    history,
    () => {},
    () => {},
  );
  brush.size = 5;
  brush.opacity = 1;
  brush.color = { r: 0, g: 0, b: 0 };
  brush.mode = "brush";
  brush.stabilization.mode = "rope";
  brush.stabilization.amount = 0.7;
  brush.stabilization.catchUp = true;

  const layer = document.activeLayer;
  const before = hashLayer(layer);

  const stabilizer = new Stabilizer();
  stabilizer.configure(brush.stabilization);

  const raw: StabPoint = {
    x: START_X,
    y: START_Y,
    pressure: 0.8,
    tiltX: 0,
    tiltY: 0,
    t: 0,
  };

  brush.begin(raw.x, raw.y, raw.pressure, raw.tiltX, raw.tiltY);
  stabilizer.begin(raw);

  const dt = 1000 / 240;
  let steps = 0;
  let lastRawX = raw.x;
  let lastRawY = raw.y;

  for (let x = START_X + STEP_X; x <= END_X; x += STEP_X) {
    steps++;
    raw.x = x;
    raw.y = START_Y + Math.sin(steps * 0.35) * 3;
    raw.t = steps * dt;
    stabilizer.add(raw);
    flush(stabilizer, brush);

    lastRawX = raw.x;
    lastRawY = raw.y;
  }

  stabilizer.end();
  flush(stabilizer, brush);
  brush.end();

  const after = hashLayer(layer);

  report(
    after !== before,
    "a stabilized stroke paints pixels",
  );
  report(
    alphaAt(layer, Math.round(lastRawX), Math.round(lastRawY)) > 0,
    "catch-up ink reaches the pen lift point",
  );
  report(
    history.undo() && hashLayer(layer) === before,
    "undo after a stabilized stroke restores the exact pixels",
  );
  report(
    history.redo() && hashLayer(layer) === after,
    "redo after a stabilized stroke restores the exact pixels",
  );

  console.log(
    `${PREFIX} ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${passed} checks)`,
  );

  return { passed, failed };
}

function flush(stabilizer: Stabilizer, brush: BrushEngine): void {
  for (let i = 0; i < stabilizer.outCount; i++) {
    const point = stabilizer.out[i];
    brush.extend(
      point.x,
      point.y,
      point.pressure,
      point.tiltX,
      point.tiltY,
    );
  }
}

function alphaAt(layer: Layer, x: number, y: number): number {
  const context = layer.canvas.getContext("2d");
  if (!context) return 0;
  return context.getImageData(x, y, 1, 1).data[3];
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
