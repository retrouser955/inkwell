/**
 * Lightweight opt-in frame profiler for the on-device perf HUD.
 * Disabled by default; all recording calls are guarded by `perf.enabled`.
 */
export type CompositeKind = "partial" | "full";

export interface PerfSnapshot {
  elapsedMs: number;
  frames: number;
  fps: number;
  frameMsAvg: number;
  frameMsMax: number;
  rafMsAvg: number;
  rafMsMax: number;
  screenMsAvg: number;
  screenMsMax: number;
  screenPartialPct: number;
  compositeCalls: number;
  partialCompositeCalls: number;
  fullCompositeCalls: number;
  compositeMsAvg: number;
  compositeMsMax: number;
  compositePartialPct: number;
  dirtyAreaAvg: number;
  brushEvents: number;
  brushMsAvg: number;
  brushMsMax: number;
  brushStamps: number;
  commitCalls: number;
  commitMsAvg: number;
  commitMsMax: number;
}

class PerfMonitor {
  enabled = false;

  private frames = 0;
  private intervalCount = 0;
  private intervalSum = 0;
  private intervalMax = 0;
  private frameMsSum = 0;
  private frameMsMax = 0;
  private screenMsSum = 0;
  private screenMsMax = 0;
  private screenPartialFrames = 0;
  private partialCompositeCalls = 0;
  private fullCompositeCalls = 0;
  private compositeMsSum = 0;
  private compositeMsMax = 0;
  private dirtyAreaSum = 0;
  private brushEvents = 0;
  private brushMsSum = 0;
  private brushMsMax = 0;
  private brushStamps = 0;
  private commitCalls = 0;
  private commitMsSum = 0;
  private commitMsMax = 0;
  private lastFrameAt = 0;

  /** Clears all accumulators, including frame-interval history. */
  reset(): void {
    this.resetWindow();
    this.lastFrameAt = 0;
  }

  recordStamp(): void {
    if (!this.enabled) return;
    this.brushStamps++;
  }

  recordBrushEvent(ms: number): void {
    if (!this.enabled) return;
    this.brushEvents++;
    this.brushMsSum += ms;
    if (ms > this.brushMsMax) this.brushMsMax = ms;
  }

  recordCommit(ms: number): void {
    if (!this.enabled) return;
    this.commitCalls++;
    this.commitMsSum += ms;
    if (ms > this.commitMsMax) this.commitMsMax = ms;
  }

  recordComposite(kind: CompositeKind, ms: number, areaPx: number): void {
    if (!this.enabled) return;
    if (kind === "partial") {
      this.partialCompositeCalls++;
      this.dirtyAreaSum += areaPx;
    } else {
      this.fullCompositeCalls++;
    }
    this.compositeMsSum += ms;
    if (ms > this.compositeMsMax) this.compositeMsMax = ms;
  }

  recordFrame(
    partialScreen: boolean,
    frameStart: number,
    drawStart: number,
    drawEnd: number,
    frameEnd: number,
  ): void {
    if (!this.enabled) return;

    if (this.lastFrameAt > 0) {
      const delta = frameStart - this.lastFrameAt;
      // Ignore long gaps after the app was idle.
      if (delta > 0 && delta < 250) {
        this.intervalCount++;
        this.intervalSum += delta;
        if (delta > this.intervalMax) this.intervalMax = delta;
      }
    }
    this.lastFrameAt = frameStart;

    const frameMs = frameEnd - frameStart;
    this.frames++;
    this.frameMsSum += frameMs;
    if (frameMs > this.frameMsMax) this.frameMsMax = frameMs;

    const screenMs = drawEnd - drawStart;
    this.screenMsSum += screenMs;
    if (screenMs > this.screenMsMax) this.screenMsMax = screenMs;
    if (partialScreen) this.screenPartialFrames++;
  }

  /** Returns the window stats and resets the accumulators for the next window. */
  consume(elapsedMs: number): PerfSnapshot {
    const frames = this.frames;
    const compositeCalls = this.partialCompositeCalls + this.fullCompositeCalls;
    const elapsed = Math.max(1, elapsedMs);
    const snapshot: PerfSnapshot = {
      elapsedMs: elapsed,
      frames,
      fps: (frames * 1000) / elapsed,
      frameMsAvg: frames > 0 ? this.frameMsSum / frames : 0,
      frameMsMax: this.frameMsMax,
      rafMsAvg:
        this.intervalCount > 0 ? this.intervalSum / this.intervalCount : 0,
      rafMsMax: this.intervalMax,
      screenMsAvg: frames > 0 ? this.screenMsSum / frames : 0,
      screenMsMax: this.screenMsMax,
      screenPartialPct:
        frames > 0 ? (this.screenPartialFrames / frames) * 100 : 0,
      compositeCalls,
      partialCompositeCalls: this.partialCompositeCalls,
      fullCompositeCalls: this.fullCompositeCalls,
      compositeMsAvg:
        compositeCalls > 0 ? this.compositeMsSum / compositeCalls : 0,
      compositeMsMax: this.compositeMsMax,
      compositePartialPct:
        compositeCalls > 0
          ? (this.partialCompositeCalls / compositeCalls) * 100
          : 0,
      dirtyAreaAvg:
        this.partialCompositeCalls > 0
          ? this.dirtyAreaSum / this.partialCompositeCalls
          : 0,
      brushEvents: this.brushEvents,
      brushMsAvg: this.brushEvents > 0 ? this.brushMsSum / this.brushEvents : 0,
      brushMsMax: this.brushMsMax,
      brushStamps: this.brushStamps,
      commitCalls: this.commitCalls,
      commitMsAvg: this.commitCalls > 0 ? this.commitMsSum / this.commitCalls : 0,
      commitMsMax: this.commitMsMax,
    };

    this.resetWindow();
    return snapshot;
  }

  private resetWindow(): void {
    this.frames = 0;
    this.intervalCount = 0;
    this.intervalSum = 0;
    this.intervalMax = 0;
    this.frameMsSum = 0;
    this.frameMsMax = 0;
    this.screenMsSum = 0;
    this.screenMsMax = 0;
    this.screenPartialFrames = 0;
    this.partialCompositeCalls = 0;
    this.fullCompositeCalls = 0;
    this.compositeMsSum = 0;
    this.compositeMsMax = 0;
    this.dirtyAreaSum = 0;
    this.brushEvents = 0;
    this.brushMsSum = 0;
    this.brushMsMax = 0;
    this.brushStamps = 0;
    this.commitCalls = 0;
    this.commitMsSum = 0;
    this.commitMsMax = 0;
  }
}

export const perf = new PerfMonitor();
