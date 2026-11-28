import { Stabilizer } from "$lib/engine/stabilizer";
import type { StabilizerMode, StabPoint } from "$lib/engine/stabilizer";
import { mulberry32 } from "$lib/engine/brushes/random";

const PREFIX = "[stabilizer self-test]";
const RADIUS = 200;
const JITTER = 2;
const HZ = 240;
const SAMPLES = 48_000;
const REVOLUTIONS = 4;
const MEASURE_FROM = SAMPLES / 2;
const SEED = 12345;

const MODES: StabilizerMode[] = ["off", "smooth", "average", "rope"];
const FILTERED_MODES: StabilizerMode[] = ["smooth", "average", "rope"];
const AMOUNTS = [0, 0.3, 0.7, 1] as const;

interface SelfTestResult {
  passed: number;
  failed: number;
}

interface CircleResult {
  /** Mean absolute radial deviation from the run's mean radius, in px. */
  jitter: number;
  /** Distance from the last emitted point to the last raw sample, in px. */
  endError: number;
  points: number;
  nan: number;
  duplicates: number;
}

/**
 * Dev-only check that the stabilizer filters a noisy 240 Hz circle more as the
 * amount rises, and that catch-up lands the stroke on the last raw sample.
 * Pure math, so it runs on an isolated stabilizer and touches no document.
 */
export function runStabilizerSelfTest(): SelfTestResult {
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

  const results = new Map<string, CircleResult>();
  for (const mode of MODES) {
    for (const amount of AMOUNTS) {
      const result = runCircle(mode, amount, true);
      results.set(`${mode}@${amount}`, result);
      console.log(
        `${PREFIX} ${mode.padEnd(7)} amount ${amount.toFixed(2)}: ` +
          `jitter ${result.jitter.toFixed(4)} px, ` +
          `end ${result.endError.toFixed(4)} px, ${result.points} points`,
      );
    }
  }

  const raw = results.get("off@0");
  if (!raw) throw new Error("missing off baseline");
  report(raw.jitter > 0.5, "the noisy circle has measurable jitter");

  for (const mode of FILTERED_MODES) {
    const zero = requireResult(results, mode, 0);
    report(
      Math.abs(zero.jitter - raw.jitter) < 1e-6 &&
        Math.abs(zero.endError) < 1e-6,
      `${mode} at amount 0 behaves as off`,
    );

    const low = requireResult(results, mode, 0.3);
    const mid = requireResult(results, mode, 0.7);
    const high = requireResult(results, mode, 1);
    report(
      low.jitter < raw.jitter,
      `${mode} amount 0.3 reduces jitter (${low.jitter.toFixed(4)} < ${raw.jitter.toFixed(4)})`,
    );
    report(
      mid.jitter < low.jitter,
      `${mode} amount 0.7 reduces jitter further (${mid.jitter.toFixed(4)} < ${low.jitter.toFixed(4)})`,
    );
    report(
      high.jitter < mid.jitter,
      `${mode} amount 1.0 reduces jitter further (${high.jitter.toFixed(4)} < ${mid.jitter.toFixed(4)})`,
    );
  }

  for (const mode of MODES) {
    for (const amount of AMOUNTS) {
      const result = requireResult(results, mode, amount);
      report(
        result.endError < 1,
        `${mode} at ${amount.toFixed(2)} catches up to the last sample (${result.endError.toFixed(4)} px)`,
      );
      report(
        result.nan === 0 && result.duplicates === 0,
        `${mode} at ${amount.toFixed(2)} has no NaN or duplicate points`,
      );
    }
  }

  checkBufferReuse(report);
  checkBeginResets(report);
  checkZeroDeltaTime(report);
  checkCatchUpOff(report);

  console.log(
    `${PREFIX} ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${passed} checks)`,
  );

  return { passed, failed };
}

function requireResult(
  results: Map<string, CircleResult>,
  mode: StabilizerMode,
  amount: number,
): CircleResult {
  const result = results.get(`${mode}@${amount}`);
  if (!result) throw new Error(`missing result for ${mode} at ${amount}`);
  return result;
}

/**
 * Draws one noisy circle through the stabilizer. Samples are evenly spaced in
 * time at 240 Hz; only the second half feeds the jitter metric so the filters
 * have settled. The radius's constant lag offset is removed by measuring
 * around the run's mean radius.
 */
function runCircle(
  mode: StabilizerMode,
  amount: number,
  catchUp: boolean,
): CircleResult {
  const stabilizer = new Stabilizer();
  stabilizer.configure({ mode, amount, catchUp });

  const random = mulberry32(SEED);
  const dt = 1000 / HZ;
  const point: StabPoint = {
    x: 0,
    y: 0,
    pressure: 0.5,
    tiltX: 0,
    tiltY: 0,
    t: 0,
  };

  const radii: number[] = [];
  let points = 0;
  let nan = 0;
  let duplicates = 0;
  let hasEmitted = false;
  let lastEmittedX = 0;
  let lastEmittedY = 0;
  let lastRawX = 0;
  let lastRawY = 0;

  const collect = (measure: boolean): void => {
    for (let i = 0; i < stabilizer.outCount; i++) {
      const out = stabilizer.out[i];
      if (!Number.isFinite(out.x) || !Number.isFinite(out.y)) nan++;
      if (!Number.isFinite(out.pressure)) nan++;
      if (
        hasEmitted &&
        out.x === lastEmittedX &&
        out.y === lastEmittedY
      ) {
        duplicates++;
      }
      lastEmittedX = out.x;
      lastEmittedY = out.y;
      hasEmitted = true;
      points++;
      if (measure) radii.push(Math.hypot(out.x, out.y));
    }
  };

  for (let i = 0; i < SAMPLES; i++) {
    const angle = (i / SAMPLES) * Math.PI * 2 * REVOLUTIONS;
    const noiseAngle = random() * Math.PI * 2;
    const noiseRadius = JITTER * Math.sqrt(random());
    const rawX = Math.cos(angle) * RADIUS + Math.cos(noiseAngle) * noiseRadius;
    const rawY = Math.sin(angle) * RADIUS + Math.sin(noiseAngle) * noiseRadius;

    point.x = rawX;
    point.y = rawY;
    point.t = i * dt;
    lastRawX = rawX;
    lastRawY = rawY;

    if (i === 0) {
      stabilizer.begin(point);
      continue;
    }

    stabilizer.add(point);
    collect(i >= MEASURE_FROM);
  }

  stabilizer.end();
  collect(false);

  let meanRadius = 0;
  for (let i = 0; i < radii.length; i++) meanRadius += radii[i];
  meanRadius = radii.length > 0 ? meanRadius / radii.length : RADIUS;

  let deviation = 0;
  for (let i = 0; i < radii.length; i++) {
    deviation += Math.abs(radii[i] - meanRadius);
  }

  return {
    jitter:
      radii.length > 0
        ? deviation / radii.length
        : Number.POSITIVE_INFINITY,
    endError: hasEmitted
      ? Math.hypot(lastEmittedX - lastRawX, lastEmittedY - lastRawY)
      : Number.POSITIVE_INFINITY,
    points,
    nan,
    duplicates,
  };
}

/** `add()` must only write into the buffer built in the constructor. */
function checkBufferReuse(
  report: (ok: boolean, label: string) => void,
): void {
  const stabilizer = new Stabilizer();
  stabilizer.configure({ mode: "rope", amount: 1, catchUp: true });
  const out = stabilizer.out;
  const first = out[0];
  const capacity = out.length;
  const point: StabPoint = {
    x: 0,
    y: 0,
    pressure: 0.5,
    tiltX: 0,
    tiltY: 0,
    t: 0,
  };

  stabilizer.begin(point);
  for (let i = 1; i <= 200; i++) {
    point.x = i * 3;
    point.y = Math.sin(i * 0.2) * 40;
    point.t = i * (1000 / HZ);
    stabilizer.add(point);
  }
  stabilizer.end();

  report(
    stabilizer.out === out &&
      stabilizer.out[0] === first &&
      stabilizer.out.length === capacity,
    "add() reuses the out array and its point objects",
  );
}

function checkBeginResets(
  report: (ok: boolean, label: string) => void,
): void {
  const stabilizer = new Stabilizer();
  stabilizer.configure({ mode: "smooth", amount: 1, catchUp: true });
  const point: StabPoint = {
    x: 0,
    y: 0,
    pressure: 0.5,
    tiltX: 0,
    tiltY: 0,
    t: 0,
  };

  stabilizer.begin(point);
  for (let i = 1; i <= 50; i++) {
    point.x = i * 4;
    point.t = i * (1000 / HZ);
    stabilizer.add(point);
  }

  point.x = 10;
  point.y = 20;
  point.t = 0;
  stabilizer.begin(point);
  point.t = 1000 / HZ;
  stabilizer.add(point);

  const first = stabilizer.out[0];
  report(
    stabilizer.outCount > 0 &&
      Math.abs(first.x - 10) < 1e-6 &&
      Math.abs(first.y - 20) < 1e-6,
    "begin() clears the previous stroke",
  );
}

function checkZeroDeltaTime(
  report: (ok: boolean, label: string) => void,
): void {
  const stabilizer = new Stabilizer();
  stabilizer.configure({ mode: "average", amount: 1, catchUp: true });
  const point: StabPoint = {
    x: 40,
    y: 50,
    pressure: 0.5,
    tiltX: 0,
    tiltY: 0,
    t: 1000,
  };

  stabilizer.begin(point);
  stabilizer.add(point);
  const firstCount = stabilizer.outCount;
  let finite = true;
  for (let i = 0; i < stabilizer.outCount; i++) {
    const out = stabilizer.out[i];
    if (
      !Number.isFinite(out.x) ||
      !Number.isFinite(out.y) ||
      !Number.isFinite(out.pressure)
    ) {
      finite = false;
    }
  }

  stabilizer.add(point);
  report(
    firstCount > 0 && finite && stabilizer.outCount === 0,
    "dt = 0 and duplicate samples emit no NaN and no duplicates",
  );
}

function checkCatchUpOff(
  report: (ok: boolean, label: string) => void,
): void {
  const stabilizer = new Stabilizer();
  stabilizer.configure({ mode: "smooth", amount: 1, catchUp: false });
  const point: StabPoint = {
    x: 0,
    y: 0,
    pressure: 0.5,
    tiltX: 0,
    tiltY: 0,
    t: 0,
  };

  stabilizer.begin(point);
  for (let i = 1; i <= 40; i++) {
    point.x = i * 5;
    point.t = i * (1000 / HZ);
    stabilizer.add(point);
  }
  stabilizer.end();

  report(
    stabilizer.outCount === 0,
    "end() emits nothing when catch-up is off",
  );
}
