export interface Mat2D {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export interface DocPoint {
  docX: number;
  docY: number;
}

export interface ScreenPoint {
  screenX: number;
  screenY: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 32;

/**
 * Maps document pixels to screen (CSS) pixels with the single matrix:
 *
 *   screenX = a * docX + c * docY + e
 *   screenY = b * docX + d * docY + f
 */
export class Viewport {
  readonly matrix: Mat2D = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

  get zoom(): number {
    return Math.hypot(this.matrix.a, this.matrix.b);
  }

  get rotation(): number {
    return Math.atan2(this.matrix.b, this.matrix.a);
  }

  fit(
    docWidth: number,
    docHeight: number,
    screenWidth: number,
    screenHeight: number,
    padding = 48,
  ): void {
    if (docWidth <= 0 || docHeight <= 0) return;

    const availableWidth = Math.max(1, screenWidth - padding * 2);
    const availableHeight = Math.max(1, screenHeight - padding * 2);
    const zoom = clamp(
      Math.min(availableWidth / docWidth, availableHeight / docHeight),
      MIN_ZOOM,
      MAX_ZOOM,
    );

    const m = this.matrix;
    m.a = zoom;
    m.b = 0;
    m.c = 0;
    m.d = zoom;
    m.e = (screenWidth - docWidth * zoom) * 0.5;
    m.f = (screenHeight - docHeight * zoom) * 0.5;
  }

  panBy(deltaScreenX: number, deltaScreenY: number): void {
    this.matrix.e += deltaScreenX;
    this.matrix.f += deltaScreenY;
  }

  zoomAt(screenX: number, screenY: number, factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;

    const currentZoom = this.zoom;
    const targetZoom = clamp(currentZoom * factor, MIN_ZOOM, MAX_ZOOM);
    const k = targetZoom / currentZoom;
    if (!Number.isFinite(k) || k === 1) return;

    const m = this.matrix;
    m.a *= k;
    m.b *= k;
    m.c *= k;
    m.d *= k;
    m.e = k * (m.e - screenX) + screenX;
    m.f = k * (m.f - screenY) + screenY;
  }

  rotateAt(screenX: number, screenY: number, angle: number): void {
    if (!Number.isFinite(angle) || angle === 0) return;

    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const m = this.matrix;

    const a = m.a;
    const b = m.b;
    const c = m.c;
    const d = m.d;

    m.a = cos * a - sin * b;
    m.b = sin * a + cos * b;
    m.c = cos * c - sin * d;
    m.d = sin * c + cos * d;

    const offsetX = m.e - screenX;
    const offsetY = m.f - screenY;
    m.e = cos * offsetX - sin * offsetY + screenX;
    m.f = sin * offsetX + cos * offsetY + screenY;
  }

  /**
   * Applies a two-finger gesture: scale and rotate around the previous
   * midpoint, then move that midpoint to the current position.
   */
  transformAt(
    previousScreenX: number,
    previousScreenY: number,
    screenX: number,
    screenY: number,
    scale: number,
    angle: number,
  ): void {
    if (!Number.isFinite(scale) || scale <= 0) return;

    const currentZoom = this.zoom;
    const targetZoom = clamp(currentZoom * scale, MIN_ZOOM, MAX_ZOOM);
    const k = targetZoom / currentZoom;
    if (!Number.isFinite(k) || k <= 0) return;

    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const m = this.matrix;

    const a = m.a;
    const b = m.b;
    const c = m.c;
    const d = m.d;

    m.a = k * (cos * a - sin * b);
    m.b = k * (sin * a + cos * b);
    m.c = k * (cos * c - sin * d);
    m.d = k * (sin * c + cos * d);

    const offsetX = m.e - previousScreenX;
    const offsetY = m.f - previousScreenY;
    m.e = k * (cos * offsetX - sin * offsetY) + screenX;
    m.f = k * (sin * offsetX + cos * offsetY) + screenY;
  }

  screenToDoc(screenX: number, screenY: number): DocPoint;
  screenToDoc(screenX: number, screenY: number, out: DocPoint): DocPoint;
  screenToDoc(
    screenX: number,
    screenY: number,
    out?: DocPoint,
  ): DocPoint {
    const result = out ?? { docX: 0, docY: 0 };
    const m = this.matrix;
    const determinant = m.a * m.d - m.b * m.c;
    if (Math.abs(determinant) < 1e-12) {
      result.docX = 0;
      result.docY = 0;
      return result;
    }

    const x = screenX - m.e;
    const y = screenY - m.f;

    result.docX = (m.d * x - m.c * y) / determinant;
    result.docY = (-m.b * x + m.a * y) / determinant;
    return result;
  }

  docToScreen(docX: number, docY: number): ScreenPoint {
    const m = this.matrix;
    return {
      screenX: m.a * docX + m.c * docY + m.e,
      screenY: m.b * docX + m.d * docY + m.f,
    };
  }
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
