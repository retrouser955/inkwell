/**
 * Standalone stroke stabilizer. It runs in SCREEN space on raw pointer samples,
 * so a plain scalar point is all it needs. It does not know about the document,
 * the viewport, the brush, or Svelte.
 *
 * `add()` may emit zero, one, or many points. The caller reads `out[0 .. outCount)`
 * before the next call. The array and every point in it are reused, so the same
 * `StabPoint` object is overwritten on later calls: copy values you need to keep.
 */

export type StabilizerMode = "off" | "smooth" | "average" | "rope";

export interface StabilizerSettings {
  mode: StabilizerMode;
  /** 0..1. 0 always behaves like `off`. */
  amount: number;
  catchUp: boolean;
}

export interface StabPoint {
  x: number;
  y: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
  t: number;
}

const OUT_CAPACITY = 384;
const MAX_AVERAGE_POINTS = 25;
const PRESSURE_TAU = 0.02;
const MAX_CATCH_UP_STEPS = 12;
const CATCH_UP_STEP_PX = 8;
const ROPE_LENGTH_PX = 150;
const ROPE_STEP_PX = 4;
const MAX_ROPE_STEPS = 64;
const SAMPLE_DT_MIN = 1;
const SAMPLE_DT_MAX = 50;
const EPSILON = 0.001;

/** Time-based EMA factor. `dtMs` must already be clamped. */
function emaAlpha(dtMs: number, tau: number): number {
  return 1 - Math.exp(-dtMs / 1000 / Math.max(tau, 1e-6));
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export class Stabilizer {
  /** Reused output buffer. Only `outCount` entries are valid. */
  readonly out: StabPoint[];
  outCount = 0;

  private mode: StabilizerMode = "off";
  private amount = 0;
  private catchUp = true;
  private active = false;

  private lastRawX = 0;
  private lastRawY = 0;
  private lastRawPressure = 0;
  private lastRawTiltX = 0;
  private lastRawTiltY = 0;
  private lastT = 0;

  /** Position filter output for the current sample. */
  private filteredX = 0;
  private filteredY = 0;

  /** Light EMA for pressure and tilt, shared by every non-off mode. */
  private pressure = 0;
  private tiltX = 0;
  private tiltY = 0;

  /** Curve rounding: previous filtered point (control) and last curve point. */
  private curveX = 0;
  private curveY = 0;
  private curveMidX = 0;
  private curveMidY = 0;
  private curvePressure = 0;
  private curveTiltX = 0;
  private curveTiltY = 0;
  private startEmitted = false;

  /** Weighted moving average ring, always filled. */
  private readonly ringX = new Float32Array(MAX_AVERAGE_POINTS);
  private readonly ringY = new Float32Array(MAX_AVERAGE_POINTS);
  private ringHead = 0;
  private ringCapacity = 1;

  /** Last emitted position, used to drop duplicate samples. */
  private lastOutX = 0;
  private lastOutY = 0;
  private hasLastOut = false;

  constructor() {
    this.out = new Array<StabPoint>(OUT_CAPACITY);
    for (let i = 0; i < OUT_CAPACITY; i++) {
      this.out[i] = { x: 0, y: 0, pressure: 0, tiltX: 0, tiltY: 0, t: 0 };
    }
  }

  configure(settings: StabilizerSettings): void {
    this.mode = settings.mode;
    this.amount = Number.isFinite(settings.amount)
      ? clamp(settings.amount, 0, 1)
      : 0;
    this.catchUp = settings.catchUp;
  }

  /** Starts a new stroke and clears every filter so no state leaks between strokes. */
  begin(p: StabPoint): void {
    this.outCount = 0;
    this.active = true;

    const x = Number.isFinite(p.x) ? p.x : 0;
    const y = Number.isFinite(p.y) ? p.y : 0;
    const pressure = Number.isFinite(p.pressure) ? p.pressure : 0;
    const tiltX = Number.isFinite(p.tiltX) ? p.tiltX : 0;
    const tiltY = Number.isFinite(p.tiltY) ? p.tiltY : 0;
    const t = Number.isFinite(p.t) ? p.t : 0;

    this.lastRawX = x;
    this.lastRawY = y;
    this.lastRawPressure = pressure;
    this.lastRawTiltX = tiltX;
    this.lastRawTiltY = tiltY;
    this.lastT = t;

    this.filteredX = x;
    this.filteredY = y;
    this.pressure = pressure;
    this.tiltX = tiltX;
    this.tiltY = tiltY;

    this.curveX = x;
    this.curveY = y;
    this.curveMidX = x;
    this.curveMidY = y;
    this.curvePressure = pressure;
    this.curveTiltX = tiltX;
    this.curveTiltY = tiltY;
    this.startEmitted = false;

    this.ringCapacity = this.averageCapacity();
    this.ringHead = this.ringCapacity - 1;
    for (let i = 0; i < this.ringCapacity; i++) {
      this.ringX[i] = x;
      this.ringY[i] = y;
    }

    this.hasLastOut = false;
    this.lastOutX = x;
    this.lastOutY = y;
  }

  /** Feeds one raw pointer sample and fills `out[0 .. outCount)`. */
  add(p: StabPoint): void {
    this.outCount = 0;

    if (!this.active) return;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;

    const rawDt = p.t - this.lastT;
    const dt = Number.isFinite(rawDt)
      ? clamp(rawDt, SAMPLE_DT_MIN, SAMPLE_DT_MAX)
      : SAMPLE_DT_MIN;
    this.lastT = p.t;

    const rawPressure = Number.isFinite(p.pressure)
      ? p.pressure
      : this.pressure;
    const rawTiltX = Number.isFinite(p.tiltX) ? p.tiltX : this.tiltX;
    const rawTiltY = Number.isFinite(p.tiltY) ? p.tiltY : this.tiltY;

    this.lastRawX = p.x;
    this.lastRawY = p.y;
    this.lastRawPressure = rawPressure;
    this.lastRawTiltX = rawTiltX;
    this.lastRawTiltY = rawTiltY;

    if (this.isOff()) {
      this.emit(p.x, p.y, rawPressure, rawTiltX, rawTiltY, p.t);
      return;
    }

    const alpha = emaAlpha(dt, PRESSURE_TAU);
    this.pressure += (rawPressure - this.pressure) * alpha;
    this.tiltX += (rawTiltX - this.tiltX) * alpha;
    this.tiltY += (rawTiltY - this.tiltY) * alpha;

    // The first emitted point is the touch position itself, so a stroke that
    // never leaves the rope still has a starting point.
    if (!this.startEmitted) {
      this.startEmitted = true;
      this.emit(
        this.curveMidX,
        this.curveMidY,
        this.pressure,
        this.tiltX,
        this.tiltY,
        p.t,
      );
    }

    switch (this.mode) {
      case "smooth":
        this.applySmooth(p, dt);
        break;
      case "average":
        this.applyAverage(p);
        break;
      case "rope":
        this.applyRope(p);
        break;
      case "off":
        break;
    }
  }

  /**
   * Ends the stroke. With catch-up on, eases from the last emitted position to
   * the final raw sample (at most 12 points) so the ink reaches the pen. With
   * catch-up off, emits nothing.
   */
  end(): void {
    this.outCount = 0;

    if (!this.active) return;
    this.active = false;

    if (!this.catchUp || this.isOff() || !this.startEmitted) return;

    const startX = this.hasLastOut ? this.lastOutX : this.curveMidX;
    const startY = this.hasLastOut ? this.lastOutY : this.curveMidY;
    const deltaX = this.lastRawX - startX;
    const deltaY = this.lastRawY - startY;
    const distance = Math.hypot(deltaX, deltaY);
    if (distance < EPSILON) return;

    const steps = clamp(
      Math.ceil(distance / CATCH_UP_STEP_PX),
      1,
      MAX_CATCH_UP_STEPS,
    );

    const startPressure = this.hasLastOut ? this.pressure : this.curvePressure;
    const startTiltX = this.hasLastOut ? this.tiltX : this.curveTiltX;
    const startTiltY = this.hasLastOut ? this.tiltY : this.curveTiltY;

    for (let step = 1; step <= steps; step++) {
      const u = step / steps;
      const eased = 1 - (1 - u) * (1 - u);
      this.emit(
        startX + deltaX * eased,
        startY + deltaY * eased,
        startPressure + (this.lastRawPressure - startPressure) * eased,
        startTiltX + (this.lastRawTiltX - startTiltX) * eased,
        startTiltY + (this.lastRawTiltY - startTiltY) * eased,
        this.lastT,
      );
    }
  }

  private isOff(): boolean {
    return this.mode === "off" || this.amount <= 0;
  }

  private averageCapacity(): number {
    return 1 + Math.round(this.amount * (MAX_AVERAGE_POINTS - 1));
  }

  private applySmooth(p: StabPoint, dt: number): void {
    const tau = Math.pow(this.amount, 1.5) * 0.15;
    const alpha = emaAlpha(dt, tau);

    this.filteredX += (p.x - this.filteredX) * alpha;
    this.filteredY += (p.y - this.filteredY) * alpha;
    this.feedCurve(p.t);
  }

  private applyAverage(p: StabPoint): void {
    const capacity = this.averageCapacity();
    if (capacity !== this.ringCapacity) {
      this.ringCapacity = capacity;
      this.ringHead = capacity - 1;
      for (let i = 0; i < capacity; i++) {
        this.ringX[i] = this.lastRawX;
        this.ringY[i] = this.lastRawY;
      }
    }

    let head = this.ringHead + 1;
    if (head >= capacity) head = 0;
    this.ringHead = head;
    this.ringX[head] = p.x;
    this.ringY[head] = p.y;

    // Linear weights: newest counts `capacity`, oldest counts 1.
    let sumX = 0;
    let sumY = 0;
    let sumWeight = 0;
    let index = head;
    for (let age = 0; age < capacity; age++) {
      const weight = capacity - age;
      sumX += this.ringX[index] * weight;
      sumY += this.ringY[index] * weight;
      sumWeight += weight;
      index--;
      if (index < 0) index = capacity - 1;
    }

    this.filteredX = sumX / sumWeight;
    this.filteredY = sumY / sumWeight;
    this.feedCurve(p.t);
  }

  private applyRope(p: StabPoint): void {
    const ropeLength = Math.pow(this.amount, 1.3) * ROPE_LENGTH_PX;
    const deltaX = p.x - this.filteredX;
    const deltaY = p.y - this.filteredY;
    const distance = Math.hypot(deltaX, deltaY);
    if (distance <= ropeLength || distance < EPSILON) return;

    const startX = this.filteredX;
    const startY = this.filteredY;
    const targetX = p.x - (deltaX / distance) * ropeLength;
    const targetY = p.y - (deltaY / distance) * ropeLength;
    const travelX = targetX - startX;
    const travelY = targetY - startY;
    const travel = Math.hypot(travelX, travelY);
    if (travel < EPSILON) return;

    // Subdivide the rope movement so the brush leaves no gaps behind it.
    let steps = Math.ceil(travel / ROPE_STEP_PX);
    if (steps < 1) steps = 1;
    if (steps > MAX_ROPE_STEPS) steps = MAX_ROPE_STEPS;

    for (let step = 1; step <= steps; step++) {
      const u = step / steps;
      this.filteredX = startX + travelX * u;
      this.filteredY = startY + travelY * u;
      this.feedCurve(p.t);
    }

    this.filteredX = targetX;
    this.filteredY = targetY;
  }

  /**
   * Curve rounding. Each filtered point closes a quadratic that runs between
   * the midpoints of consecutive filtered segments, with the previous filtered
   * point as control. The join between two curves is therefore tangent-smooth
   * and the emitted points sit on the rounded path.
   */
  private feedCurve(t: number): void {
    const midX = (this.curveX + this.filteredX) * 0.5;
    const midY = (this.curveY + this.filteredY) * 0.5;

    const startX = this.curveMidX;
    const startY = this.curveMidY;
    const controlX = this.curveX;
    const controlY = this.curveY;
    const length = Math.hypot(midX - startX, midY - startY);

    let count = 2 + Math.floor(length / 16);
    if (count > 4) count = 4;

    const startPressure = this.curvePressure;
    const startTiltX = this.curveTiltX;
    const startTiltY = this.curveTiltY;

    for (let step = 1; step <= count; step++) {
      const u = step / count;
      const inverse = 1 - u;
      const a = inverse * inverse;
      const b = 2 * inverse * u;
      const c = u * u;
      this.emit(
        a * startX + b * controlX + c * midX,
        a * startY + b * controlY + c * midY,
        startPressure + (this.pressure - startPressure) * u,
        startTiltX + (this.tiltX - startTiltX) * u,
        startTiltY + (this.tiltY - startTiltY) * u,
        t,
      );
    }

    this.curveMidX = midX;
    this.curveMidY = midY;
    this.curveX = this.filteredX;
    this.curveY = this.filteredY;
    this.curvePressure = this.pressure;
    this.curveTiltX = this.tiltX;
    this.curveTiltY = this.tiltY;
  }

  /** Writes one point into the reused buffer unless it repeats the last one. */
  private emit(
    x: number,
    y: number,
    pressure: number,
    tiltX: number,
    tiltY: number,
    t: number,
  ): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (
      this.hasLastOut &&
      Math.abs(x - this.lastOutX) < EPSILON &&
      Math.abs(y - this.lastOutY) < EPSILON
    ) {
      return;
    }
    if (this.outCount >= OUT_CAPACITY) return;

    const point = this.out[this.outCount];
    point.x = x;
    point.y = y;
    point.pressure = Number.isFinite(pressure) ? pressure : 0;
    point.tiltX = Number.isFinite(tiltX) ? tiltX : 0;
    point.tiltY = Number.isFinite(tiltY) ? tiltY : 0;
    point.t = Number.isFinite(t) ? t : 0;

    this.outCount++;
    this.lastOutX = x;
    this.lastOutY = y;
    this.hasLastOut = true;
  }
}
