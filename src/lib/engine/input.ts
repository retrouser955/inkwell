import type { Viewport } from "./viewport";

interface PointerState {
  screenX: number;
  screenY: number;
}

const WHEEL_ZOOM_SPEED = 0.0015;
const WHEEL_ROTATE_SPEED = 0.0015;
const LINE_HEIGHT = 16;
const PAGE_HEIGHT = 100;

export class ViewportInput {
  private readonly canvas: HTMLCanvasElement;
  private readonly viewport: Viewport;
  private readonly onChange: () => void;

  private readonly pointers = new Map<number, PointerState>();

  private spaceDown = false;
  private panPointerId: number | null = null;
  private lastPanScreenX = 0;
  private lastPanScreenY = 0;

  private gestureActive = false;
  private gesturePointerA = -1;
  private gesturePointerB = -1;
  private gesturePreviousMidX = 0;
  private gesturePreviousMidY = 0;
  private gesturePreviousDistance = 0;
  private gesturePreviousAngle = 0;

  constructor(
    canvas: HTMLCanvasElement,
    viewport: Viewport,
    onChange: () => void,
  ) {
    this.canvas = canvas;
    this.viewport = viewport;
    this.onChange = onChange;

    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerEnd);
    canvas.addEventListener("pointercancel", this.onPointerEnd);
    canvas.addEventListener("lostpointercapture", this.onPointerEnd);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onWindowBlur);
  }

  destroy(): void {
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerup", this.onPointerEnd);
    this.canvas.removeEventListener("pointercancel", this.onPointerEnd);
    this.canvas.removeEventListener("lostpointercapture", this.onPointerEnd);
    this.canvas.removeEventListener("wheel", this.onWheel);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onWindowBlur);

    this.pointers.clear();
    this.gestureActive = false;
    this.panPointerId = null;
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "touch") {
      this.trackTouchPointer(event);
      return;
    }

    if (
      event.pointerType === "mouse" &&
      event.button === 0 &&
      this.spaceDown
    ) {
      this.beginPan(event);
    }
  };

  private readonly onPointerMove = (event: PointerEvent) => {
    const pointer = this.pointers.get(event.pointerId);
    if (pointer) {
      pointer.screenX = event.offsetX;
      pointer.screenY = event.offsetY;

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
    if (this.pointers.delete(event.pointerId)) {
      this.releasePointerCapture(event.pointerId);

      if (this.pointers.size === 2) {
        this.beginGesture();
      } else {
        this.endGesture();
      }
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
    if (event.code !== "Space" || isEditable(event.target)) return;
    event.preventDefault();
    this.spaceDown = true;
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    if (event.code !== "Space" || isEditable(event.target)) return;
    event.preventDefault();
    this.spaceDown = false;

    if (this.panPointerId !== null) {
      this.endPan(this.panPointerId);
    }
  };

  private readonly onWindowBlur = () => {
    this.spaceDown = false;
    if (this.panPointerId !== null) {
      this.endPan(this.panPointerId);
    }
  };

  private trackTouchPointer(event: PointerEvent): void {
    this.pointers.set(event.pointerId, {
      screenX: event.offsetX,
      screenY: event.offsetY,
    });
    this.setPointerCapture(event.pointerId);
    event.preventDefault();

    if (this.pointers.size === 2) {
      this.beginGesture();
    } else if (this.pointers.size > 2) {
      this.endGesture();
    }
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
    this.gesturePointerA = -1;
    this.gesturePointerB = -1;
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

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;

  const tagName = target.tagName;
  return tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT";
}
