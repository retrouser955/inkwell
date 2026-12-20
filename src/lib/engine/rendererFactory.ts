import type { Document } from "./document";
import { Canvas2DRenderer, type Renderer } from "./renderer";
import type { Viewport } from "./viewport";
import { WebGL2Renderer, webgl2Supported } from "./webglRenderer";

/**
 * Picks the WebGL2 renderer when the platform supports document-sized
 * textures, falling back to Canvas2D otherwise. Add `?renderer=2d` to force
 * the Canvas2D path for comparison or diagnostics.
 */
export function createRenderer(
  canvas: HTMLCanvasElement,
  document: Document,
  viewport: Viewport,
): Renderer {
  let force2d = false;
  if (typeof window !== "undefined") {
    try {
      force2d =
        new URLSearchParams(window.location.search).get("renderer") === "2d";
    } catch {
      force2d = false;
    }
  }

  if (!force2d && webgl2Supported(document)) {
    try {
      return new WebGL2Renderer(canvas, document, viewport);
    } catch (error) {
      console.warn(
        "[renderer] WebGL2 initialization failed; using Canvas2D:",
        error,
      );
    }
  }

  return new Canvas2DRenderer(canvas, document, viewport);
}
