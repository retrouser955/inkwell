import type { Document } from "../document";
import type { DocPoint, Viewport } from "../viewport";

export interface TransformRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Affine mapping: x' = a*x + c*y + e, y' = b*x + d*y + f. */
export interface AffineMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const TRANSFORM_HIT_NONE = -1;
export const TRANSFORM_HIT_MOVE = 8;
export const TRANSFORM_HIT_ROTATE = 9;

const ROTATE_HANDLE_OFFSET = 40;
const HANDLE_HIT_HALF = 22;
const SNAP_STEP = Math.PI / 12;
const MIN_SCALE = 0.01;
const MAX_SCALE = 1000;
const DRAG_NONE = 0;
const DRAG_MOVE = 1;
const DRAG_SCALE = 2;
const DRAG_ROTATE = 3;

/**
 * Cropped, masked pixels lifted out of a layer plus their affine placement.
 * The canvas is in source-local coordinates; matrix maps (0, 0) to
 * srcRect's document origin when the lift starts.
 */
export class FloatingSelection {
  readonly canvas: OffscreenCanvas;
  readonly srcRect: TransformRect;
  readonly matrix: AffineMatrix;
  readonly layerId: string;
  /** Layer pixels under srcRect before the lift erased them. */
  readonly beforeSnapshot: ImageData;
  readonly frame = new TransformFrame();
  /** Mutated in place by updateDocumentBounds(). */
  readonly documentBounds = { x: 0, y: 0, w: 0, h: 0 };

  constructor(
    canvas: OffscreenCanvas,
    srcRect: TransformRect,
    layerId: string,
    beforeSnapshot: ImageData,
  ) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Floating selection needs a 2D context.");

    this.canvas = canvas;
    this.srcRect = srcRect;
    this.layerId = layerId;
    this.beforeSnapshot = beforeSnapshot;
    this.matrix = {
      a: 1,
      b: 0,
      c: 0,
      d: 1,
      e: srcRect.x,
      f: srcRect.y,
    };
    this.updateDocumentBounds();
  }

  get width(): number {
    return this.canvas.width;
  }

  get height(): number {
    return this.canvas.height;
  }

  /** True when scaling/rotation are identity and the offset is whole pixels. */
  isIntegerTranslation(): boolean {
    const matrix = this.matrix;
    return (
      matrix.a === 1 &&
      matrix.b === 0 &&
      matrix.c === 0 &&
      matrix.d === 1 &&
      Number.isInteger(matrix.e) &&
      Number.isInteger(matrix.f)
    );
  }

  /** Draws the floating pixels with the current placement. */
  drawInto(context: OffscreenCanvasRenderingContext2D): void {
    if (this.width <= 0 || this.height <= 0) return;

    const matrix = this.matrix;
    context.save();
    context.setTransform(
      matrix.a,
      matrix.b,
      matrix.c,
      matrix.d,
      matrix.e,
      matrix.f,
    );
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.imageSmoothingEnabled = !this.isIntegerTranslation();
    context.imageSmoothingQuality = "high";
    context.drawImage(this.canvas, 0, 0);
    context.restore();
  }

  translate(docDX: number, docDY: number): void {
    this.matrix.e += docDX;
    this.matrix.f += docDY;
  }

  /** Mirrors the content in its own local frame about the local center. */
  flip(axis: "h" | "v"): void {
    const centerX = this.width * 0.5;
    const centerY = this.height * 0.5;
    const scaleX = axis === "h" ? -1 : 1;
    const scaleY = axis === "v" ? -1 : 1;
    this.applyLocalScale(scaleX, scaleY, centerX, centerY);
  }

  /** Axis-aligned document bounds of the transformed canvas. */
  updateDocumentBounds(): void {
    const matrix = this.matrix;
    const width = this.width;
    const height = this.height;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < 4; i++) {
      const localX = i === 1 || i === 2 ? width : 0;
      const localY = i >= 2 ? height : 0;
      const docX = matrix.a * localX + matrix.c * localY + matrix.e;
      const docY = matrix.b * localX + matrix.d * localY + matrix.f;
      if (docX < minX) minX = docX;
      if (docX > maxX) maxX = docX;
      if (docY < minY) minY = docY;
      if (docY > maxY) maxY = docY;
    }

    this.documentBounds.x = minX;
    this.documentBounds.y = minY;
    this.documentBounds.w = maxX - minX;
    this.documentBounds.h = maxY - minY;
  }

  /** Local-frame scale about a local pivot; mutates the matrix in place. */
  applyLocalScale(
    scaleX: number,
    scaleY: number,
    pivotX: number,
    pivotY: number,
  ): void {
    const matrix = this.matrix;
    const a = matrix.a;
    const b = matrix.b;
    const c = matrix.c;
    const d = matrix.d;
    const e = pivotX * (1 - scaleX);
    const f = pivotY * (1 - scaleY);

    matrix.a = a * scaleX;
    matrix.b = b * scaleX;
    matrix.c = c * scaleY;
    matrix.d = d * scaleY;
    matrix.e = a * e + c * f + matrix.e;
    matrix.f = b * e + d * f + matrix.f;
  }

  /** Local-frame rotation about the local center; mutates the matrix. */
  applyLocalRotation(angle: number): void {
    const matrix = this.matrix;
    const a = matrix.a;
    const b = matrix.b;
    const c = matrix.c;
    const d = matrix.d;
    const centerX = this.width * 0.5;
    const centerY = this.height * 0.5;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const e = centerX - (cos * centerX - sin * centerY);
    const f = centerY - (sin * centerX + cos * centerY);

    matrix.a = a * cos + c * sin;
    matrix.b = b * cos + d * sin;
    matrix.c = -a * sin + c * cos;
    matrix.d = -b * sin + d * cos;
    matrix.e = a * e + c * f + matrix.e;
    matrix.f = b * e + d * f + matrix.f;
  }

  dispose(): void {
    this.canvas.width = 1;
    this.canvas.height = 1;
  }
}

/**
 * Screen-space geometry for the transform overlay. Reused by the renderer and
 * hit testing so both always agree. All writes are in place.
 */
export class TransformFrame {
  /** Screen corners: TL, TR, BR, BL. */
  readonly corners = new Float32Array(8);
  /** Screen handles: corners and edge midpoints in clockwise order. */
  readonly handles = new Float32Array(16);
  rotateX = 0;
  rotateY = 0;
  centerX = 0;
  centerY = 0;
  topMidX = 0;
  topMidY = 0;

  private a = 1;
  private b = 0;
  private c = 0;
  private d = 1;
  private e = 0;
  private f = 0;
  private width = 0;
  private height = 0;

  update(floating: FloatingSelection, viewport: Viewport): void {
    const matrix = floating.matrix;
    const view = viewport.matrix;

    this.a = view.a * matrix.a + view.c * matrix.b;
    this.b = view.b * matrix.a + view.d * matrix.b;
    this.c = view.a * matrix.c + view.c * matrix.d;
    this.d = view.b * matrix.c + view.d * matrix.d;
    this.e = view.a * matrix.e + view.c * matrix.f + view.e;
    this.f = view.b * matrix.e + view.d * matrix.f + view.f;

    const width = floating.width;
    const height = floating.height;
    this.width = width;
    this.height = height;
    const halfWidth = width * 0.5;
    const halfHeight = height * 0.5;

    for (let i = 0; i < 4; i++) {
      const localX = i === 1 || i === 2 ? width : 0;
      const localY = i >= 2 ? height : 0;
      this.corners[i * 2] = this.a * localX + this.c * localY + this.e;
      this.corners[i * 2 + 1] =
        this.b * localX + this.d * localY + this.f;
    }

    // 0 TL, 1 top, 2 TR, 3 right, 4 BR, 5 bottom, 6 BL, 7 left.
    this.setHandle(0, 0, 0);
    this.setHandle(1, halfWidth, 0);
    this.setHandle(2, width, 0);
    this.setHandle(3, width, halfHeight);
    this.setHandle(4, width, height);
    this.setHandle(5, halfWidth, height);
    this.setHandle(6, 0, height);
    this.setHandle(7, 0, halfHeight);

    this.centerX = this.a * halfWidth + this.c * halfHeight + this.e;
    this.centerY = this.b * halfWidth + this.d * halfHeight + this.f;
    this.topMidX = this.handles[2];
    this.topMidY = this.handles[3];

    let normalX = this.topMidX - this.centerX;
    let normalY = this.topMidY - this.centerY;
    const length = Math.hypot(normalX, normalY);
    if (length > 0.0001) {
      normalX /= length;
      normalY /= length;
    } else {
      normalX = 0;
      normalY = -1;
    }
    this.rotateX = this.topMidX + normalX * ROTATE_HANDLE_OFFSET;
    this.rotateY = this.topMidY + normalY * ROTATE_HANDLE_OFFSET;
  }

  hitTest(screenX: number, screenY: number): number {
    if (
      Math.abs(screenX - this.rotateX) <= HANDLE_HIT_HALF &&
      Math.abs(screenY - this.rotateY) <= HANDLE_HIT_HALF
    ) {
      return TRANSFORM_HIT_ROTATE;
    }

    for (let i = 0; i < 8; i++) {
      if (
        Math.abs(screenX - this.handles[i * 2]) <= HANDLE_HIT_HALF &&
        Math.abs(screenY - this.handles[i * 2 + 1]) <= HANDLE_HIT_HALF
      ) {
        return i;
      }
    }

    const determinant = this.a * this.d - this.b * this.c;
    if (Math.abs(determinant) < 1e-9) return TRANSFORM_HIT_NONE;

    const x = screenX - this.e;
    const y = screenY - this.f;
    const localX = (this.d * x - this.c * y) / determinant;
    const localY = (-this.b * x + this.a * y) / determinant;
    if (
      localX >= 0 &&
      localX <= this.width &&
      localY >= 0 &&
      localY <= this.height
    ) {
      return TRANSFORM_HIT_MOVE;
    }

    return TRANSFORM_HIT_NONE;
  }

  private setHandle(
    index: number,
    localX: number,
    localY: number,
  ): void {
    this.handles[index * 2] = this.a * localX + this.c * localY + this.e;
    this.handles[index * 2 + 1] =
      this.b * localX + this.d * localY + this.f;
  }
}

/**
 * Pointer interaction for the floating selection. Every move recomputes the
 * matrix from the drag-start matrix, so the updates are allocation-free and
 * never push history.
 */
export class TransformTool {
  uniform = true;
  snap = false;

  private readonly document: Document;
  private readonly viewport: Viewport;
  private readonly onChange: () => void;
  private readonly startMatrix: AffineMatrix = {
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    e: 0,
    f: 0,
  };
  private readonly scratchDoc: DocPoint = { docX: 0, docY: 0 };

  private dragMode = DRAG_NONE;
  private startDocX = 0;
  private startDocY = 0;
  private startAngle = 0;
  private centerDocX = 0;
  private centerDocY = 0;
  private pivotLocalX = 0;
  private pivotLocalY = 0;
  private handleLocalX = 0;
  private handleLocalY = 0;
  private scaleXAxis = false;
  private scaleYAxis = false;

  constructor(
    document: Document,
    viewport: Viewport,
    onChange: () => void,
  ) {
    this.document = document;
    this.viewport = viewport;
    this.onChange = onChange;
  }

  get isActive(): boolean {
    return this.document.floatingSelection !== null;
  }

  get isDragging(): boolean {
    return this.dragMode !== DRAG_NONE;
  }

  /** Returns false when the press did not land on the box or a handle. */
  begin(screenX: number, screenY: number): boolean {
    const floating = this.document.floatingSelection;
    if (!floating || this.dragMode !== DRAG_NONE) return false;

    floating.frame.update(floating, this.viewport);
    const hit = floating.frame.hitTest(screenX, screenY);
    if (hit === TRANSFORM_HIT_NONE) return false;

    const matrix = floating.matrix;
    this.startMatrix.a = matrix.a;
    this.startMatrix.b = matrix.b;
    this.startMatrix.c = matrix.c;
    this.startMatrix.d = matrix.d;
    this.startMatrix.e = matrix.e;
    this.startMatrix.f = matrix.f;
    const point = this.viewport.screenToDoc(
      screenX,
      screenY,
      this.scratchDoc,
    );
    this.startDocX = point.docX;
    this.startDocY = point.docY;

    if (hit === TRANSFORM_HIT_MOVE) {
      this.dragMode = DRAG_MOVE;
    } else if (hit === TRANSFORM_HIT_ROTATE) {
      this.dragMode = DRAG_ROTATE;
      this.centerDocX =
        matrix.a * floating.width * 0.5 +
        matrix.c * floating.height * 0.5 +
        matrix.e;
      this.centerDocY =
        matrix.b * floating.width * 0.5 +
        matrix.d * floating.height * 0.5 +
        matrix.f;
      this.startAngle = Math.atan2(
        screenY - floating.frame.centerY,
        screenX - floating.frame.centerX,
      );
    } else {
      this.dragMode = DRAG_SCALE;
      this.setScaleHandle(hit, floating.width, floating.height);
    }

    this.document.transformDragging = true;
    return true;
  }

  move(screenX: number, screenY: number): void {
    const floating = this.document.floatingSelection;
    if (!floating || this.dragMode === DRAG_NONE) return;

    const point = this.viewport.screenToDoc(
      screenX,
      screenY,
      this.scratchDoc,
    );

    if (this.dragMode === DRAG_MOVE) {
      const matrix = floating.matrix;
      matrix.e = this.startMatrix.e + (point.docX - this.startDocX);
      matrix.f = this.startMatrix.f + (point.docY - this.startDocY);
    } else if (this.dragMode === DRAG_SCALE) {
      this.applyScale(floating, point.docX, point.docY);
    } else if (this.dragMode === DRAG_ROTATE) {
      this.applyRotation(floating, screenX, screenY);
    }

    this.document.markTransformChanged();
    this.onChange();
  }

  endDrag(): void {
    if (this.dragMode === DRAG_NONE) return;
    this.dragMode = DRAG_NONE;
    this.document.transformDragging = false;
  }

  commit(): void {
    this.endDrag();
    this.document.commitTransform();
  }

  cancel(): void {
    this.endDrag();
    this.document.cancelTransform();
  }

  flip(axis: "h" | "v"): void {
    const floating = this.document.floatingSelection;
    if (!floating) return;
    floating.flip(axis);
    this.document.markTransformChanged();
    this.onChange();
  }

  nudge(docDX: number, docDY: number): void {
    const floating = this.document.floatingSelection;
    if (!floating) return;
    floating.translate(docDX, docDY);
    this.document.markTransformChanged();
    this.onChange();
  }

  private setScaleHandle(
    handle: number,
    width: number,
    height: number,
  ): void {
    const halfWidth = width * 0.5;
    const halfHeight = height * 0.5;

    switch (handle) {
      case 0:
        this.pivotLocalX = width;
        this.pivotLocalY = height;
        this.handleLocalX = 0;
        this.handleLocalY = 0;
        this.scaleXAxis = true;
        this.scaleYAxis = true;
        break;
      case 1:
        this.pivotLocalX = halfWidth;
        this.pivotLocalY = height;
        this.handleLocalX = halfWidth;
        this.handleLocalY = 0;
        this.scaleXAxis = false;
        this.scaleYAxis = true;
        break;
      case 2:
        this.pivotLocalX = 0;
        this.pivotLocalY = height;
        this.handleLocalX = width;
        this.handleLocalY = 0;
        this.scaleXAxis = true;
        this.scaleYAxis = true;
        break;
      case 3:
        this.pivotLocalX = 0;
        this.pivotLocalY = halfHeight;
        this.handleLocalX = width;
        this.handleLocalY = halfHeight;
        this.scaleXAxis = true;
        this.scaleYAxis = false;
        break;
      case 4:
        this.pivotLocalX = 0;
        this.pivotLocalY = 0;
        this.handleLocalX = width;
        this.handleLocalY = height;
        this.scaleXAxis = true;
        this.scaleYAxis = true;
        break;
      case 5:
        this.pivotLocalX = halfWidth;
        this.pivotLocalY = 0;
        this.handleLocalX = halfWidth;
        this.handleLocalY = height;
        this.scaleXAxis = false;
        this.scaleYAxis = true;
        break;
      case 6:
        this.pivotLocalX = width;
        this.pivotLocalY = 0;
        this.handleLocalX = 0;
        this.handleLocalY = height;
        this.scaleXAxis = true;
        this.scaleYAxis = true;
        break;
      default:
        this.pivotLocalX = width;
        this.pivotLocalY = halfHeight;
        this.handleLocalX = 0;
        this.handleLocalY = halfHeight;
        this.scaleXAxis = true;
        this.scaleYAxis = false;
        break;
    }
  }

  private applyScale(
    floating: FloatingSelection,
    docX: number,
    docY: number,
  ): void {
    const start = this.startMatrix;
    const determinant = start.a * start.d - start.b * start.c;
    if (Math.abs(determinant) < 1e-9) return;

    const x = docX - start.e;
    const y = docY - start.f;
    const localX = (start.d * x - start.c * y) / determinant;
    const localY = (-start.b * x + start.a * y) / determinant;

    let scaleX = 1;
    let scaleY = 1;

    if (this.scaleXAxis) {
      const denominator = this.handleLocalX - this.pivotLocalX;
      if (denominator !== 0) {
        scaleX = (localX - this.pivotLocalX) / denominator;
      }
    }
    if (this.scaleYAxis) {
      const denominator = this.handleLocalY - this.pivotLocalY;
      if (denominator !== 0) {
        scaleY = (localY - this.pivotLocalY) / denominator;
      }
    }

    scaleX = clampScale(scaleX);
    scaleY = clampScale(scaleY);
    if (this.scaleXAxis && this.scaleYAxis && this.uniform) {
      const common = Math.max(scaleX, scaleY);
      scaleX = common;
      scaleY = common;
    }

    floating.matrix.a = start.a * scaleX;
    floating.matrix.b = start.b * scaleX;
    floating.matrix.c = start.c * scaleY;
    floating.matrix.d = start.d * scaleY;
    floating.matrix.e =
      start.a * this.pivotLocalX * (1 - scaleX) +
      start.c * this.pivotLocalY * (1 - scaleY) +
      start.e;
    floating.matrix.f =
      start.b * this.pivotLocalX * (1 - scaleX) +
      start.d * this.pivotLocalY * (1 - scaleY) +
      start.f;
  }

  private applyRotation(
    floating: FloatingSelection,
    screenX: number,
    screenY: number,
  ): void {
    const view = this.viewport.matrix;
    const centerScreenX =
      view.a * this.centerDocX + view.c * this.centerDocY + view.e;
    const centerScreenY =
      view.b * this.centerDocX + view.d * this.centerDocY + view.f;
    const angle = Math.atan2(
      screenY - centerScreenY,
      screenX - centerScreenX,
    );

    let delta = angle - this.startAngle;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    if (this.snap) {
      delta = Math.round(delta / SNAP_STEP) * SNAP_STEP;
    }

    const start = this.startMatrix;
    // A mirrored (flipped) transform has a negative determinant, which makes a
    // positive local rotation turn the other way on screen. Negate the
    // screen-space delta so the box keeps following the pointer.
    if (start.a * start.d - start.b * start.c < 0) delta = -delta;

    const startA = start.a;
    const startB = start.b;
    const startC = start.c;
    const startD = start.d;
    const centerX = floating.width * 0.5;
    const centerY = floating.height * 0.5;
    const cos = Math.cos(delta);
    const sin = Math.sin(delta);
    const e = centerX - (cos * centerX - sin * centerY);
    const f = centerY - (sin * centerX + cos * centerY);

    floating.matrix.a = startA * cos + startC * sin;
    floating.matrix.b = startB * cos + startD * sin;
    floating.matrix.c = -startA * sin + startC * cos;
    floating.matrix.d = -startB * sin + startD * cos;
    floating.matrix.e = startA * e + startC * f + start.e;
    floating.matrix.f = startB * e + startD * f + start.f;
  }
}

function clampScale(value: number): number {
  if (!Number.isFinite(value) || value < MIN_SCALE) return MIN_SCALE;
  if (value > MAX_SCALE) return MAX_SCALE;
  return value;
}
