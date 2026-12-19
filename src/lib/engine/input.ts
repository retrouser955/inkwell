import type { BrushEngine } from "./brush";
import type { SampledColor } from "./eyedropper";
import type { History } from "./history";
import type { SelectTool } from "./selection/selectTool";
import type { TransformTool } from "./selection/transform";
import { Stabilizer } from "./stabilizer";
import { perf } from "./perf";
import type { StabPoint } from "./stabilizer";
import type { DocPoint, Viewport } from "./viewport";

interface PointerState {
  screenX: number;
  screenY: number;
  downScreenX: number;
  downScreenY: number;
}

export interface EyedropperInputHandler {
  sample(docX: number, docY: number): SampledColor | null;
  hover(
    color: SampledColor | null,
    screenX: number,
    screenY: number,
    docX: number,
    docY: number,
  ): void;
  apply(color: SampledColor | null): void;
  cancel(): void;
}

const WHEEL_ZOOM_SPEED = 0.0015;
const WHEEL_ROTATE_SPEED = 0.0015;
const LINE_HEIGHT = 16;
const PAGE_HEIGHT = 100;
const MOUSE_PRESSURE = 0.5;
const TAP_MAX_DURATION = 250;
const TAP_MAX_MOVEMENT = 10;
const TAP_MAX_MOVEMENT_SQUARED = TAP_MAX_MOVEMENT * TAP_MAX_MOVEMENT;
const GESTURE_MAX_ANGLE = 0.1;
const HOLD_TO_PICK_MS = 450;
const HOLD_TO_PICK_MOVE = 6;
const HOLD_TO_PICK_MOVE_SQUARED = HOLD_TO_PICK_MOVE * HOLD_TO_PICK_MOVE;

export class ViewportInput {
  private readonly canvas: HTMLCanvasElement;
  private readonly viewport: Viewport;
  private readonly brush: BrushEngine;
  private readonly history: History;
  private readonly selectTool: SelectTool;
  private readonly transformTool: TransformTool;
  private readonly onCursor: (
    screenX: number,
    screenY: number,
    visible: boolean,
  ) => void;
  private readonly onChange: () => void;
  private readonly onRope: () => void;

  private readonly pointers = new Map<number, PointerState>();
  private readonly activePenPointers = new Set<number>();
  private readonly scratchDocPoint: DocPoint = { docX: 0, docY: 0 };
  private readonly stabilizer = new Stabilizer();
  private readonly scratchStabPoint: StabPoint = {
    x: 0,
    y: 0,
    pressure: 0,
    tiltX: 0,
    tiltY: 0,
    t: 0,
  };

  /** False while a modal screen (the gallery) owns the keyboard. */
  enabled = true;
  /** Set by the page while the select tool is active. */
  selectActive = false;
  /** Set by the page while the eyedropper tool is active. */
  eyedropperActive = false;
  /** Page-owned sampler and overlay callbacks for the eyedropper. */
  eyedropper: EyedropperInputHandler | null = null;
  /** Press-and-hold picking, synced from the eyedropper options. */
  holdToPick = true;
  /** Pen barrel button picking, synced from the eyedropper options. */
  barrelButtonPicks = false;
  /** Switches the active tool to the eyedropper for a hold/barrel press. */
  onHoldToPick: (() => void) | null = null;
  /** True for read-only cloud viewers: only pan, zoom, and touch nav work. */
  readOnly = false;
  /** Called when a read-only viewer tries to use a drawing tool. */
  onReadOnly: (() => void) | null = null;
  /** Optional collaboration hook for live in-progress stroke previews. */
  onStrokePreview:
    | ((phase: "start" | "move" | "end", docX: number, docY: number) => void)
    | null = null;

  /** Rope visual state, read by the UI overlay while a rope stroke is active. */
  ropeActive = false;
  ropeBrushScreenX = 0;
  ropeBrushScreenY = 0;
  ropePenScreenX = 0;
  ropePenScreenY = 0;

  private strokePointerId: number | null = null;
  private selectPointerId: number | null = null;
  private transformPointerId: number | null = null;
  private eyedropperPointerId: number | null = null;
  private lastStrokeDocX = 0;
  private lastStrokeDocY = 0;
  private batchEmitted = false;
  private eyedropperFrame = 0;
  private pendingEyedropperScreenX = 0;
  private pendingEyedropperScreenY = 0;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private holdEligible = false;
  private holdDownScreenX = 0;
  private holdDownScreenY = 0;
  private holdScreenX = 0;
  private holdScreenY = 0;
  private spaceDown = false;
  private panPointerId: number | null = null;
  private lastPanScreenX = 0;
  private lastPanScreenY = 0;

  private gestureActive = false;
  private gestureCommitted = false;
  private gesturePointerA = -1;
  private gesturePointerB = -1;
  private gesturePreviousMidX = 0;
  private gesturePreviousMidY = 0;
  private gesturePreviousDistance = 0;
  private gesturePreviousAngle = 0;

  private touchTapActive = false;
  private touchTapStartTime = 0;
  private touchTapMaxPointers = 0;
  private touchTapCancelled = false;

  constructor(
    canvas: HTMLCanvasElement,
    viewport: Viewport,
    brush: BrushEngine,
    history: History,
    selectTool: SelectTool,
    transformTool: TransformTool,
    onCursor: (
      screenX: number,
      screenY: number,
      visible: boolean,
    ) => void,
    onChange: () => void,
    onRope: () => void,
  ) {
    this.canvas = canvas;
    this.viewport = viewport;
    this.brush = brush;
    this.history = history;
    this.selectTool = selectTool;
    this.transformTool = transformTool;
    this.onCursor = onCursor;
    this.onChange = onChange;
    this.onRope = onRope;

    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerEnd);
    canvas.addEventListener("pointercancel", this.onPointerEnd);
    canvas.addEventListener("lostpointercapture", this.onPointerEnd);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onWindowBlur);
  }

  destroy(): void {
    this.clearHoldTimer();
    this.endStroke();
    this.cancelSelect();
    this.cancelTransformPointer();
    this.cancelEyedropper();
    this.activePenPointers.clear();
    this.onCursor(0, 0, false);

    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerup", this.onPointerEnd);
    this.canvas.removeEventListener("pointercancel", this.onPointerEnd);
    this.canvas.removeEventListener("lostpointercapture", this.onPointerEnd);
    this.canvas.removeEventListener("pointerleave", this.onPointerLeave);
    this.canvas.removeEventListener("wheel", this.onWheel);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onWindowBlur);

    this.pointers.clear();
    this.gestureActive = false;
    this.gestureCommitted = false;
    this.panPointerId = null;
    this.resetTouchTapSession();
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    this.updateCursor(event);

    if (this.readOnly) {
      if (
        (event.pointerType === "pen" || event.pointerType === "mouse") &&
        event.button === 0 &&
        this.spaceDown
      ) {
        this.beginPan(event);
        return;
      }
      if (event.pointerType === "touch" && this.activePenPointers.size === 0) {
        this.trackTouchPointer(event);
        return;
      }
      event.preventDefault();
      this.onReadOnly?.();
      return;
    }

    if (
      event.pointerType === "pen" &&
      this.barrelButtonPicks &&
      (event.button === 2 || (event.buttons & 2) !== 0)
    ) {
      event.preventDefault();
      this.activePenPointers.add(event.pointerId);
      this.cancelTouchPointers();

      if (this.transformTool.isActive || this.transformPointerId !== null) {
        return;
      }
      if (this.selectPointerId !== null || this.panPointerId !== null) {
        return;
      }

      if (this.spaceDown) {
        this.beginPan(event);
        return;
      }

      if (this.eyedropperPointerId !== null) return;
      this.convertToEyedropper(
        event.pointerId,
        event.offsetX,
        event.offsetY,
      );
      return;
    }

    if (
      this.transformTool.isActive &&
      (event.pointerType === "pen" || event.pointerType === "mouse")
    ) {
      if (event.pointerType === "pen") {
        this.activePenPointers.add(event.pointerId);
        this.cancelTouchPointers();
      } else {
        if (this.activePenPointers.size > 0) return;
        if (event.button !== 0) return;
      }

      if (this.spaceDown) {
        this.beginPan(event);
        return;
      }

      if (this.transformPointerId !== null) return;
      if (this.transformTool.begin(event.offsetX, event.offsetY)) {
        this.transformPointerId = event.pointerId;
        this.setPointerCapture(event.pointerId);
      }
      event.preventDefault();
      return;
    }

    if (
      this.selectActive &&
      (event.pointerType === "pen" || event.pointerType === "mouse")
    ) {
      if (event.pointerType === "pen") {
        this.activePenPointers.add(event.pointerId);
        this.cancelTouchPointers();
      } else {
        if (this.activePenPointers.size > 0) return;
        if (event.button !== 0) return;
      }

      if (this.spaceDown) {
        this.beginPan(event);
        return;
      }

      if (this.selectPointerId !== null) return;
      const started = this.selectTool.begin(
        event.offsetX,
        event.offsetY,
        event.pointerType,
      );
      if (started) {
        this.selectPointerId = event.pointerId;
        this.setPointerCapture(event.pointerId);
      }
      event.preventDefault();
      return;
    }

    if (
      this.eyedropperActive &&
      (event.pointerType === "pen" || event.pointerType === "mouse")
    ) {
      if (event.pointerType === "pen") {
        this.activePenPointers.add(event.pointerId);
        this.cancelTouchPointers();
      } else {
        if (this.activePenPointers.size > 0) return;
        if (event.button !== 0) return;
      }

      if (this.spaceDown) {
        this.beginPan(event);
        return;
      }

      if (this.eyedropperPointerId !== null) return;
      this.beginEyedropper(event);
      return;
    }

    if (event.pointerType === "pen") {
      this.activePenPointers.add(event.pointerId);
      this.cancelTouchPointers();
      this.beginStroke(event);
      return;
    }

    if (event.pointerType === "mouse") {
      if (this.activePenPointers.size > 0) return;
      if (event.button !== 0) return;

      if (this.spaceDown) {
        this.beginPan(event);
      } else {
        this.beginStroke(event);
      }
      return;
    }

    if (event.pointerType === "touch") {
      if (this.activePenPointers.size > 0) {
        event.preventDefault();
        return;
      }
      this.trackTouchPointer(event);
    }
  };

  private readonly onPointerMove = (event: PointerEvent) => {
    this.updateCursor(event);

    if (event.pointerId === this.eyedropperPointerId) {
      this.scheduleEyedropperSample(event.offsetX, event.offsetY);
      event.preventDefault();
      return;
    }

    if (event.pointerId === this.transformPointerId) {
      this.extendTransform(event);
      event.preventDefault();
      return;
    }

    if (event.pointerId === this.selectPointerId) {
      this.extendSelect(event);
      event.preventDefault();
      return;
    }

    if (event.pointerId === this.strokePointerId) {
      if (
        this.barrelButtonPicks &&
        event.pointerType === "pen" &&
        (event.buttons & 2) !== 0
      ) {
        this.convertToEyedropper(
          event.pointerId,
          event.offsetX,
          event.offsetY,
        );
        event.preventDefault();
        return;
      }

      this.updateHoldPosition(event);
      this.extendStroke(event);
      event.preventDefault();
      return;
    }

    const pointer = this.pointers.get(event.pointerId);
    if (pointer) {
      pointer.screenX = event.offsetX;
      pointer.screenY = event.offsetY;

      const deltaDownX = event.offsetX - pointer.downScreenX;
      const deltaDownY = event.offsetY - pointer.downScreenY;
      if (
        deltaDownX * deltaDownX + deltaDownY * deltaDownY >=
        TAP_MAX_MOVEMENT_SQUARED
      ) {
        this.touchTapCancelled = true;
      }

      if (this.pointers.size === 2) {
        if (this.gestureActive) {
          this.updateGesture();
        } else {
          this.beginGesture();
        }
        event.preventDefault();
      } else {
        this.endGesture();
      }
      return;
    }

    if (event.pointerId === this.panPointerId) {
      const screenX = event.offsetX;
      const screenY = event.offsetY;
      const deltaScreenX = screenX - this.lastPanScreenX;
      const deltaScreenY = screenY - this.lastPanScreenY;

      this.lastPanScreenX = screenX;
      this.lastPanScreenY = screenY;

      if (deltaScreenX !== 0 || deltaScreenY !== 0) {
        this.viewport.panBy(deltaScreenX, deltaScreenY);
        this.onChange();
      }

      event.preventDefault();
    }
  };

  private readonly onPointerEnd = (event: PointerEvent) => {
    if (event.pointerType === "pen") {
      this.activePenPointers.delete(event.pointerId);
    }

    if (event.pointerId === this.eyedropperPointerId) {
      const handler = this.eyedropper;
      const pointerId = this.eyedropperPointerId;
      this.eyedropperPointerId = null;
      this.cancelEyedropperFrame();
      this.releasePointerCapture(pointerId);

      if (event.type === "pointerup" && handler) {
        const point = this.viewport.screenToDoc(
          event.offsetX,
          event.offsetY,
          this.scratchDocPoint,
        );
        handler.apply(handler.sample(point.docX, point.docY));
      } else {
        handler?.cancel();
      }
      return;
    }

    if (event.pointerId === this.transformPointerId) {
      if (event.type === "pointerup") {
        this.extendTransform(event);
      }
      this.transformTool.endDrag();
      this.transformPointerId = null;
      this.releasePointerCapture(event.pointerId);
      return;
    }

    if (event.pointerId === this.selectPointerId) {
      if (event.type === "pointerup") {
        this.extendSelect(event);
        this.selectTool.finish();
      } else {
        this.selectTool.cancel();
      }
      this.selectPointerId = null;
      this.releasePointerCapture(event.pointerId);
      return;
    }

    if (event.pointerId === this.strokePointerId) {
      // The pointerup position is the real pen lift point; feed it through the
      // stabilizer before catch-up so the stroke ends there.
      if (event.type === "pointerup") this.extendStroke(event, true);
      this.endStroke();
      return;
    }

    if (this.pointers.delete(event.pointerId)) {
      if (event.type !== "pointerup") {
        this.touchTapCancelled = true;
      }

      if (this.pointers.size === 0) {
        this.finishTouchTap();
        this.endGesture();
      } else if (this.pointers.size === 2) {
        this.beginGesture();
      } else {
        this.endGesture();
      }

      this.releasePointerCapture(event.pointerId);
      return;
    }

    if (event.pointerId === this.panPointerId) {
      this.endPan(event.pointerId);
    }
  };

  private readonly onWheel = (event: WheelEvent) => {
    event.preventDefault();

    let deltaY = event.deltaY;
    if (event.deltaMode === 1) {
      deltaY *= LINE_HEIGHT;
    } else if (event.deltaMode === 2) {
      deltaY *= PAGE_HEIGHT;
    }
    if (deltaY === 0) return;

    const screenX = event.offsetX;
    const screenY = event.offsetY;

    if (event.altKey) {
      this.viewport.rotateAt(
        screenX,
        screenY,
        deltaY * WHEEL_ROTATE_SPEED,
      );
    } else {
      this.viewport.zoomAt(
        screenX,
        screenY,
        Math.exp(-deltaY * WHEEL_ZOOM_SPEED),
      );
    }

    this.onChange();
  };

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (!this.enabled) return;

    const target = event.target;

    if (event.key === "Escape" && this.eyedropperPointerId !== null) {
      event.preventDefault();
      this.cancelEyedropper();
      return;
    }

    if (this.transformTool.isActive && !isEditable(target)) {
      if (event.key === "Escape") {
        event.preventDefault();
        this.transformTool.cancel();
        return;
      }
      if (event.key === "Enter" && !isInteractive(target)) {
        event.preventDefault();
        this.transformTool.commit();
        return;
      }

      const step = event.shiftKey ? 10 : 1;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        this.transformTool.nudge(-step, 0);
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        this.transformTool.nudge(step, 0);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        this.transformTool.nudge(0, -step);
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        this.transformTool.nudge(0, step);
        return;
      }
    }

    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      event.key.toLowerCase() === "z" &&
      !isEditable(target)
    ) {
      event.preventDefault();
      if (this.strokePointerId !== null || this.transformTool.isActive) return;

      if (event.shiftKey) {
        this.history.redo();
      } else {
        this.history.undo();
      }
      return;
    }

    if (event.code !== "Space" || isInteractive(target)) return;
    event.preventDefault();
    this.spaceDown = true;
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    if (!this.enabled) return;
    if (event.code !== "Space" || isEditable(event.target)) return;
    event.preventDefault();
    this.spaceDown = false;

    if (this.panPointerId !== null) {
      this.endPan(this.panPointerId);
    }
  };

  private readonly onWindowBlur = () => {
    this.spaceDown = false;
    this.clearHoldTimer();
    this.onCursor(0, 0, false);

    if (this.strokePointerId !== null) {
      this.endStroke();
    }
    this.cancelSelect();
    this.cancelTransformPointer();
    this.cancelEyedropper();
    this.activePenPointers.clear();

    if (this.panPointerId !== null) {
      this.endPan(this.panPointerId);
    }

    for (const pointerId of this.pointers.keys()) {
      this.releasePointerCapture(pointerId);
    }
    this.pointers.clear();
    this.endGesture();
    this.resetTouchTapSession();
  };

  private readonly onPointerLeave = () => {
    this.onCursor(0, 0, false);
  };

  private updateCursor(event: PointerEvent): void {
    if (
      this.selectActive ||
      this.transformTool.isActive ||
      this.eyedropperActive ||
      event.pointerType === "touch"
    ) {
      this.onCursor(0, 0, false);
      return;
    }

    this.onCursor(event.offsetX, event.offsetY, true);
  }

  private extendTransform(event: PointerEvent): void {
    const coalesced = event.getCoalescedEvents
      ? event.getCoalescedEvents()
      : null;
    if (coalesced) {
      for (let i = 0; i < coalesced.length; i++) {
        this.transformTool.move(coalesced[i].offsetX, coalesced[i].offsetY);
      }
    }
    this.transformTool.move(event.offsetX, event.offsetY);
  }

  private cancelTransformPointer(): void {
    if (this.transformPointerId === null) return;

    const pointerId = this.transformPointerId;
    this.transformPointerId = null;
    this.transformTool.endDrag();
    this.releasePointerCapture(pointerId);
  }

  private extendSelect(event: PointerEvent): void {
    const coalesced = event.getCoalescedEvents
      ? event.getCoalescedEvents()
      : null;
    if (coalesced) {
      for (let i = 0; i < coalesced.length; i++) {
        this.selectTool.move(coalesced[i].offsetX, coalesced[i].offsetY);
      }
    }
    this.selectTool.move(event.offsetX, event.offsetY);
  }

  private cancelSelect(): void {
    if (this.selectPointerId === null) return;

    const pointerId = this.selectPointerId;
    this.selectPointerId = null;
    this.selectTool.cancel();
    this.releasePointerCapture(pointerId);
  }

  /** Turns the eyedropper mode on or off; leaving it cancels a live pick. */
  setEyedropperActive(active: boolean): void {
    if (this.eyedropperActive === active) return;
    this.eyedropperActive = active;
    if (!active) this.cancelEyedropper();
  }

  private beginEyedropper(event: PointerEvent): void {
    if (!this.eyedropper) return;

    this.eyedropperPointerId = event.pointerId;
    this.setPointerCapture(event.pointerId);
    this.emitEyedropperSample(event.offsetX, event.offsetY);
    event.preventDefault();
  }

  private scheduleEyedropperSample(
    screenX: number,
    screenY: number,
  ): void {
    this.pendingEyedropperScreenX = screenX;
    this.pendingEyedropperScreenY = screenY;
    if (this.eyedropperFrame !== 0) return;

    this.eyedropperFrame = requestAnimationFrame(() => {
      this.eyedropperFrame = 0;
      if (this.eyedropperPointerId === null) return;
      this.emitEyedropperSample(
        this.pendingEyedropperScreenX,
        this.pendingEyedropperScreenY,
      );
    });
  }

  private emitEyedropperSample(screenX: number, screenY: number): void {
    const handler = this.eyedropper;
    if (!handler) return;

    const point = this.viewport.screenToDoc(
      screenX,
      screenY,
      this.scratchDocPoint,
    );
    const color = handler.sample(point.docX, point.docY);
    handler.hover(color, screenX, screenY, point.docX, point.docY);
  }

  private cancelEyedropperFrame(): void {
    if (this.eyedropperFrame === 0) return;
    cancelAnimationFrame(this.eyedropperFrame);
    this.eyedropperFrame = 0;
  }

  private cancelEyedropper(): void {
    const pointerId = this.eyedropperPointerId;
    if (pointerId === null) return;

    this.eyedropperPointerId = null;
    this.cancelEyedropperFrame();
    this.releasePointerCapture(pointerId);
    this.eyedropper?.cancel();
  }

  private armHoldToPick(event: PointerEvent): void {
    this.clearHoldTimer();

    this.holdDownScreenX = event.offsetX;
    this.holdDownScreenY = event.offsetY;
    this.holdScreenX = event.offsetX;
    this.holdScreenY = event.offsetY;

    if (!this.holdToPick) return;
    if (this.brush.mode === "eraser") return;
    if (this.brush.preset.blend === "erase") return;

    this.holdEligible = true;
    this.holdTimer = setTimeout(this.onHoldToPickTimer, HOLD_TO_PICK_MS);
  }

  private updateHoldPosition(event: PointerEvent): void {
    this.holdScreenX = event.offsetX;
    this.holdScreenY = event.offsetY;
    if (this.holdTimer === null) return;

    const deltaX = event.offsetX - this.holdDownScreenX;
    const deltaY = event.offsetY - this.holdDownScreenY;
    if (deltaX * deltaX + deltaY * deltaY >= HOLD_TO_PICK_MOVE_SQUARED) {
      this.clearHoldTimer();
    }
  }

  private readonly onHoldToPickTimer = () => {
    this.holdTimer = null;

    const pointerId = this.strokePointerId;
    if (!this.holdEligible || pointerId === null) return;

    const deltaX = this.holdScreenX - this.holdDownScreenX;
    const deltaY = this.holdScreenY - this.holdDownScreenY;
    if (deltaX * deltaX + deltaY * deltaY >= HOLD_TO_PICK_MOVE_SQUARED) {
      this.holdEligible = false;
      return;
    }

    this.convertToEyedropper(pointerId, this.holdScreenX, this.holdScreenY);
  };

  private clearHoldTimer(): void {
    if (this.holdTimer !== null) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
    this.holdEligible = false;
  }

  /**
   * Cancels the in-progress stroke (if the given pointer owns it) and keeps the
   * pointer down as an eyedropper pick. The page switches the tool so the UI
   * follows along.
   */
  private convertToEyedropper(
    pointerId: number,
    screenX: number,
    screenY: number,
  ): void {
    this.clearHoldTimer();

    if (this.strokePointerId === pointerId) {
      this.strokePointerId = null;
      this.ropeActive = false;
      this.onRope();
      this.brush.cancel();
      this.onStrokePreview?.("end", 0, 0);
      this.onChange();
    }

    this.eyedropperPointerId = pointerId;
    this.setPointerCapture(pointerId);
    this.onHoldToPick?.();
    this.emitEyedropperSample(screenX, screenY);
    this.vibratePick();
  }

  private vibratePick(): void {
    try {
      if (
        typeof navigator !== "undefined" &&
        typeof navigator.vibrate === "function"
      ) {
        navigator.vibrate(10);
      }
    } catch {
      // Vibration is optional and may be unavailable or blocked.
    }
  }

  private beginStroke(event: PointerEvent): void {
    this.endStroke();

    if (this.panPointerId !== null) {
      this.endPan(this.panPointerId);
    }

    const docPoint = this.viewport.screenToDoc(
      event.offsetX,
      event.offsetY,
      this.scratchDocPoint,
    );
    const isPen = event.pointerType === "pen";
    const beginStart = perf.enabled ? performance.now() : 0;
    const started = this.brush.begin(
      docPoint.docX,
      docPoint.docY,
      isPen ? clamp01(event.pressure) : MOUSE_PRESSURE,
      isPen ? event.tiltX : 0,
      isPen ? event.tiltY : 0,
    );
    if (perf.enabled) perf.recordBrushEvent(performance.now() - beginStart);
    event.preventDefault();
    if (!started) return;

    this.onStrokePreview?.("start", docPoint.docX, docPoint.docY);
    this.fillStabPoint(event, isPen, false);
    this.stabilizer.configure(this.brush.stabilization);
    this.stabilizer.begin(this.scratchStabPoint);

    this.ropeActive =
      this.brush.stabilization.mode === "rope" &&
      this.brush.stabilization.amount > 0;
    this.ropeBrushScreenX = event.offsetX;
    this.ropeBrushScreenY = event.offsetY;
    this.ropePenScreenX = event.offsetX;
    this.ropePenScreenY = event.offsetY;

    this.strokePointerId = event.pointerId;
    this.setPointerCapture(event.pointerId);
    this.armHoldToPick(event);
  }

  private extendStroke(event: PointerEvent, lift = false): void {
    const perfStart = perf.enabled ? performance.now() : 0;
    const isPen = event.pointerType === "pen";
    const coalesced = event.getCoalescedEvents
      ? event.getCoalescedEvents()
      : null;

    this.brush.beginBatch();
    this.batchEmitted = false;
    try {
      if (coalesced) {
        for (let i = 0; i < coalesced.length; i++) {
          this.extendStrokePoint(coalesced[i], isPen);
        }
      }
      this.extendStrokePoint(event, isPen, lift);
    } finally {
      this.brush.endBatch();
    }

    if (this.batchEmitted) {
      this.onStrokePreview?.(
        "move",
        this.lastStrokeDocX,
        this.lastStrokeDocY,
      );
    }
    if (this.ropeActive) this.onRope();
    if (perf.enabled) perf.recordBrushEvent(performance.now() - perfStart);
  }

  private extendStrokePoint(
    event: PointerEvent,
    isPen: boolean,
    keepPressure = false,
  ): void {
    this.fillStabPoint(event, isPen, keepPressure);
    this.stabilizer.add(this.scratchStabPoint);
    this.flushStabilizer();
  }

  private flushStabilizer(): void {
    for (let i = 0; i < this.stabilizer.outCount; i++) {
      const point = this.stabilizer.out[i];
      this.ropeBrushScreenX = point.x;
      this.ropeBrushScreenY = point.y;

      const docPoint = this.viewport.screenToDoc(
        point.x,
        point.y,
        this.scratchDocPoint,
      );
      this.brush.extend(
        docPoint.docX,
        docPoint.docY,
        point.pressure,
        point.tiltX,
        point.tiltY,
      );
      this.lastStrokeDocX = docPoint.docX;
      this.lastStrokeDocY = docPoint.docY;
      this.batchEmitted = true;
    }
  }

  private fillStabPoint(
    event: PointerEvent,
    isPen: boolean,
    keepPressure: boolean,
  ): void {
    const point = this.scratchStabPoint;
    point.x = event.offsetX;
    point.y = event.offsetY;
    // Pointer Events report pressure 0 on pointerup, so the lift sample keeps
    // the last pressure and tilt instead of tapering the stroke to nothing.
    if (!keepPressure) {
      point.pressure = isPen ? clamp01(event.pressure) : MOUSE_PRESSURE;
      point.tiltX = isPen ? event.tiltX : 0;
      point.tiltY = isPen ? event.tiltY : 0;
    }
    point.t = event.timeStamp;

    this.ropePenScreenX = point.x;
    this.ropePenScreenY = point.y;
  }

  private endStroke(): void {
    this.clearHoldTimer();

    const pointerId = this.strokePointerId;
    if (pointerId === null) return;

    this.strokePointerId = null;
    this.stabilizer.end();
    const finishStart = perf.enabled ? performance.now() : 0;
    this.brush.beginBatch();
    try {
      this.flushStabilizer();
    } finally {
      this.brush.endBatch();
    }
    if (perf.enabled) perf.recordBrushEvent(performance.now() - finishStart);
    this.ropeActive = false;
    this.onRope();
    const commitStart = perf.enabled ? performance.now() : 0;
    this.brush.end();
    if (perf.enabled) perf.recordCommit(performance.now() - commitStart);
    this.onStrokePreview?.("end", 0, 0);
    this.releasePointerCapture(pointerId);
  }

  private trackTouchPointer(event: PointerEvent): void {
    if (this.pointers.size === 0) {
      this.touchTapActive = true;
      this.touchTapStartTime = performance.now();
      this.touchTapMaxPointers = 0;
      this.touchTapCancelled = false;
    }

    this.pointers.set(event.pointerId, {
      screenX: event.offsetX,
      screenY: event.offsetY,
      downScreenX: event.offsetX,
      downScreenY: event.offsetY,
    });
    this.touchTapMaxPointers = Math.max(
      this.touchTapMaxPointers,
      this.pointers.size,
    );
    if (this.pointers.size > 3) {
      this.touchTapCancelled = true;
    }

    this.setPointerCapture(event.pointerId);
    event.preventDefault();

    if (this.pointers.size === 2) {
      this.beginGesture();
    } else if (this.pointers.size > 2) {
      this.endGesture();
    }
  }

  private cancelTouchPointers(): void {
    if (this.pointers.size === 0) return;

    for (const pointerId of this.pointers.keys()) {
      this.releasePointerCapture(pointerId);
    }
    this.pointers.clear();
    this.endGesture();
    this.resetTouchTapSession();
  }

  private beginPan(event: PointerEvent): void {
    this.panPointerId = event.pointerId;
    this.lastPanScreenX = event.offsetX;
    this.lastPanScreenY = event.offsetY;
    this.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  private endPan(pointerId: number): void {
    if (this.panPointerId !== pointerId) return;
    this.panPointerId = null;
    this.releasePointerCapture(pointerId);
  }

  private beginGesture(): void {
    if (this.pointers.size !== 2) {
      this.endGesture();
      return;
    }

    const iterator = this.pointers.entries();
    const first = iterator.next();
    const second = iterator.next();
    if (first.done || second.done) {
      this.endGesture();
      return;
    }

    const [pointerA, stateA] = first.value;
    const [pointerB, stateB] = second.value;

    const deltaX = stateA.screenX - stateB.screenX;
    const deltaY = stateA.screenY - stateB.screenY;
    const distance = Math.hypot(deltaX, deltaY);

    this.gesturePointerA = pointerA;
    this.gesturePointerB = pointerB;
    this.gesturePreviousMidX = (stateA.screenX + stateB.screenX) * 0.5;
    this.gesturePreviousMidY = (stateA.screenY + stateB.screenY) * 0.5;
    this.gesturePreviousDistance = distance;
    this.gesturePreviousAngle = Math.atan2(deltaY, deltaX);
    this.gestureActive = distance > 1;
    this.gestureCommitted = false;
  }

  private updateGesture(): void {
    const stateA = this.pointers.get(this.gesturePointerA);
    const stateB = this.pointers.get(this.gesturePointerB);
    if (!stateA || !stateB) {
      this.beginGesture();
      return;
    }

    const deltaX = stateA.screenX - stateB.screenX;
    const deltaY = stateA.screenY - stateB.screenY;
    const distance = Math.hypot(deltaX, deltaY);
    if (distance < 1 || this.gesturePreviousDistance < 1) {
      this.beginGesture();
      return;
    }

    const midX = (stateA.screenX + stateB.screenX) * 0.5;
    const midY = (stateA.screenY + stateB.screenY) * 0.5;
    const angle = Math.atan2(deltaY, deltaX);

    let deltaAngle = angle - this.gesturePreviousAngle;
    if (deltaAngle > Math.PI) {
      deltaAngle -= Math.PI * 2;
    } else if (deltaAngle < -Math.PI) {
      deltaAngle += Math.PI * 2;
    }

    const scale = distance / this.gesturePreviousDistance;

    if (!this.gestureCommitted) {
      const midDeltaX = midX - this.gesturePreviousMidX;
      const midDeltaY = midY - this.gesturePreviousMidY;
      if (
        midDeltaX * midDeltaX + midDeltaY * midDeltaY <
          TAP_MAX_MOVEMENT_SQUARED &&
        Math.abs(distance - this.gesturePreviousDistance) <
          TAP_MAX_MOVEMENT &&
        Math.abs(deltaAngle) < GESTURE_MAX_ANGLE
      ) {
        return;
      }

      this.gestureCommitted = true;
      this.touchTapCancelled = true;
    }

    this.viewport.transformAt(
      this.gesturePreviousMidX,
      this.gesturePreviousMidY,
      midX,
      midY,
      scale,
      deltaAngle,
    );

    this.gesturePreviousMidX = midX;
    this.gesturePreviousMidY = midY;
    this.gesturePreviousDistance = distance;
    this.gesturePreviousAngle = angle;

    this.onChange();
  }

  private endGesture(): void {
    this.gestureActive = false;
    this.gestureCommitted = false;
    this.gesturePointerA = -1;
    this.gesturePointerB = -1;
  }

  private finishTouchTap(): void {
    if (!this.touchTapActive) return;

    const elapsed = performance.now() - this.touchTapStartTime;
    const pointerCount = this.touchTapMaxPointers;
    const cancelled = this.touchTapCancelled;
    this.resetTouchTapSession();

    if (cancelled || elapsed > TAP_MAX_DURATION) return;
    if (this.strokePointerId !== null) return;

    if (pointerCount === 2) {
      this.history.undo();
    } else if (pointerCount === 3) {
      this.history.redo();
    }
  }

  private resetTouchTapSession(): void {
    this.touchTapActive = false;
    this.touchTapStartTime = 0;
    this.touchTapMaxPointers = 0;
    this.touchTapCancelled = false;
  }

  private setPointerCapture(pointerId: number): void {
    try {
      this.canvas.setPointerCapture(pointerId);
    } catch {
      // The pointer may already be gone before capture is established.
    }
  }

  private releasePointerCapture(pointerId: number): void {
    try {
      if (this.canvas.hasPointerCapture(pointerId)) {
        this.canvas.releasePointerCapture(pointerId);
      }
    } catch {
      // The pointer may already be inactive.
    }
  }
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;

  const tagName = target.tagName;
  return tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT";
}

function isInteractive(target: EventTarget | null): boolean {
  if (isEditable(target)) return true;
  return target instanceof HTMLElement && target.tagName === "BUTTON";
}
