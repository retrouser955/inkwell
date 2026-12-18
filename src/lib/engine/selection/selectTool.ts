import type { Document } from "../document";
import type { DocPoint, Viewport } from "../viewport";
import type { SelectMode } from "./selection";

export type SelectShape = "rect" | "ellipse" | "lasso" | "wand";
export type WandSample = "layer" | "all";
export type SelectionPreviewShape = Exclude<SelectShape, "wand">;

/** Live drag geometry, read by the renderer while the pointer is down. */
export interface SelectionPreview {
  shape: SelectionPreviewShape;
  startDocX: number;
  startDocY: number;
  currentDocX: number;
  currentDocY: number;
  /** Lasso points in document coordinates, reused between drags. */
  points: Float32Array;
  pointCount: number;
}

const SHAPE_TAP_SLOP = 3;
const SHAPE_TAP_SLOP_SQUARED = SHAPE_TAP_SLOP * SHAPE_TAP_SLOP;
const WAND_TAP_SLOP = 8;
const WAND_TAP_SLOP_SQUARED = WAND_TAP_SLOP * WAND_TAP_SLOP;
const LASSO_POINT_SPACING = 2;
const LASSO_POINT_SPACING_SQUARED =
  LASSO_POINT_SPACING * LASSO_POINT_SPACING;
const INITIAL_LASSO_POINTS = 512;

/**
 * Rectangle, ellipse, lasso, and magic-wand input. It works in document
 * space, bypasses the stroke stabilizer, and commits through Document's
 * selection methods so every selection change is undoable.
 */
export class SelectTool {
  shape: SelectShape = "rect";
  mode: SelectMode = "replace";
  tolerance = 32;
  contiguous = true;
  sample: WandSample = "layer";

  /** Set by a future transform prompt; input is ignored while true. */
  transformActive = false;

  private readonly document: Document;
  private readonly viewport: Viewport;
  private readonly onChange: () => void;
  private readonly scratchPoint: DocPoint = { docX: 0, docY: 0 };

  private active = false;
  private downScreenX = 0;
  private downScreenY = 0;
  private lastLassoScreenX = 0;
  private lastLassoScreenY = 0;
  private startDocX = 0;
  private startDocY = 0;
  private currentDocX = 0;
  private currentDocY = 0;
  private moved = false;
  private wandDistanceSquared = 0;

  /** Pair buffer: x0, y0, x1, y1, ... Grows by doubling. */
  private lassoPoints = new Float32Array(INITIAL_LASSO_POINTS * 2);
  private lassoCount = 0;
  private lassoMinX = 0;
  private lassoMinY = 0;
  private lassoMaxX = 0;
  private lassoMaxY = 0;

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
    return this.active;
  }

  /** Returns false when the gesture is refused (transform or active stroke). */
  begin(
    screenX: number,
    screenY: number,
    pointerType: "pen" | "mouse",
  ): boolean {
    if (this.active || this.transformActive) return false;
    if (this.document.strokeActive) return false;
    if (pointerType !== "pen" && pointerType !== "mouse") return false;

    this.active = true;
    this.downScreenX = screenX;
    this.downScreenY = screenY;
    this.lastLassoScreenX = screenX;
    this.lastLassoScreenY = screenY;
    this.moved = false;
    this.wandDistanceSquared = 0;
    this.lassoCount = 0;

    const point = this.viewport.screenToDoc(
      screenX,
      screenY,
      this.scratchPoint,
    );
    this.startDocX = point.docX;
    this.startDocY = point.docY;
    this.currentDocX = point.docX;
    this.currentDocY = point.docY;

    if (this.shape === "lasso") {
      this.pushLassoPoint(point.docX, point.docY);
    }

    this.publishPreview();
    return true;
  }

  /** Adds one coalesced pointer sample. Never allocates except to grow lasso. */
  move(screenX: number, screenY: number): void {
    if (!this.active) return;

    const deltaX = screenX - this.downScreenX;
    const deltaY = screenY - this.downScreenY;
    const distanceSquared = deltaX * deltaX + deltaY * deltaY;
    if (distanceSquared >= SHAPE_TAP_SLOP_SQUARED) this.moved = true;
    if (distanceSquared > this.wandDistanceSquared) {
      this.wandDistanceSquared = distanceSquared;
    }

    const point = this.viewport.screenToDoc(
      screenX,
      screenY,
      this.scratchPoint,
    );
    this.currentDocX = point.docX;
    this.currentDocY = point.docY;

    if (this.shape === "lasso") {
      const lassoDeltaX = screenX - this.lastLassoScreenX;
      const lassoDeltaY = screenY - this.lastLassoScreenY;
      if (
        lassoDeltaX * lassoDeltaX + lassoDeltaY * lassoDeltaY >=
        LASSO_POINT_SPACING_SQUARED
      ) {
        this.pushLassoPoint(point.docX, point.docY);
        this.lastLassoScreenX = screenX;
        this.lastLassoScreenY = screenY;
      }
    }

    this.publishPreview();
  }

  /** Commits the gesture on pointerup. */
  finish(): void {
    if (!this.active) return;

    const shape = this.shape;
    const mode = this.mode;

    if (shape === "wand") {
      const isTap = this.wandDistanceSquared <= WAND_TAP_SLOP_SQUARED;
      const docX = this.startDocX;
      const docY = this.startDocY;
      this.endSession();

      if (isTap) {
        this.document.magicWand(
          docX,
          docY,
          this.tolerance,
          this.contiguous,
          mode,
          this.sample === "all" ? "composite" : "layer",
        );
      }
      return;
    }

    if (!this.moved) {
      const replace = mode === "replace";
      this.endSession();
      if (replace) this.document.deselect();
      return;
    }

    const startDocX = this.startDocX;
    const startDocY = this.startDocY;
    const currentDocX = this.currentDocX;
    const currentDocY = this.currentDocY;
    const points = this.lassoPoints;
    const pointCount = this.lassoCount;

    this.endSession();

    if (shape === "lasso") {
      if (pointCount < 3) return;

      this.document.applySelectionShape(
        (context) => {
          context.beginPath();
          context.moveTo(points[0], points[1]);
          for (let i = 1; i < pointCount; i++) {
            context.lineTo(points[i * 2], points[i * 2 + 1]);
          }
          context.closePath();
          context.fill();
        },
        mode,
        {
          x: this.lassoMinX,
          y: this.lassoMinY,
          w: this.lassoMaxX - this.lassoMinX,
          h: this.lassoMaxY - this.lassoMinY,
        },
      );
      return;
    }

    if (shape === "ellipse") {
      const centerX = (startDocX + currentDocX) * 0.5;
      const centerY = (startDocY + currentDocY) * 0.5;
      const radiusX = Math.abs(currentDocX - startDocX) * 0.5;
      const radiusY = Math.abs(currentDocY - startDocY) * 0.5;
      if (radiusX < 0.5 || radiusY < 0.5) return;

      this.document.applySelectionShape(
        (context) => {
          context.beginPath();
          context.ellipse(
            centerX,
            centerY,
            radiusX,
            radiusY,
            0,
            0,
            Math.PI * 2,
          );
          context.fill();
        },
        mode,
        {
          x: centerX - radiusX,
          y: centerY - radiusY,
          w: radiusX * 2,
          h: radiusY * 2,
        },
      );
      return;
    }

    const left = Math.min(startDocX, currentDocX);
    const top = Math.min(startDocY, currentDocY);
    const width = Math.abs(currentDocX - startDocX);
    const height = Math.abs(currentDocY - startDocY);
    if (width < 1 || height < 1) return;

    this.document.applySelectionShape(
      (context) => {
        context.fillRect(left, top, width, height);
      },
      mode,
      { x: left, y: top, w: width, h: height },
    );
  }

  /** Drops the current gesture without changing the selection. */
  cancel(): void {
    if (!this.active) return;
    this.endSession();
  }

  private endSession(): void {
    this.active = false;
    this.document.selectionPreview = null;
    this.onChange();
  }

  private publishPreview(): void {
    if (this.shape === "wand") {
      this.document.selectionPreview = null;
      return;
    }

    this.document.selectionPreview = {
      shape: this.shape,
      startDocX: this.startDocX,
      startDocY: this.startDocY,
      currentDocX: this.currentDocX,
      currentDocY: this.currentDocY,
      points: this.lassoPoints,
      pointCount: this.lassoCount,
    };
  }

  private pushLassoPoint(docX: number, docY: number): void {
    const needed = (this.lassoCount + 1) * 2;
    if (needed > this.lassoPoints.length) {
      const grown = new Float32Array(this.lassoPoints.length * 2);
      grown.set(this.lassoPoints);
      this.lassoPoints = grown;
    }

    this.lassoPoints[this.lassoCount * 2] = docX;
    this.lassoPoints[this.lassoCount * 2 + 1] = docY;
    if (this.lassoCount === 0) {
      this.lassoMinX = docX;
      this.lassoMaxX = docX;
      this.lassoMinY = docY;
      this.lassoMaxY = docY;
    } else {
      if (docX < this.lassoMinX) this.lassoMinX = docX;
      if (docX > this.lassoMaxX) this.lassoMaxX = docX;
      if (docY < this.lassoMinY) this.lassoMinY = docY;
      if (docY > this.lassoMaxY) this.lassoMaxY = docY;
    }
    this.lassoCount++;
  }
}
