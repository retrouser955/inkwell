/**
 * Image placement into a document. Pure TS: no Svelte and no Tauri.
 *
 * Decoding lives in `imageDecode.ts` so layer imports and reference windows
 * share the same limits and downscaling. This module only decides where a
 * decoded image lands inside the document.
 */

export interface ImagePlacement {
  /** Document coordinate of the placed image's top-left corner. */
  x: number;
  y: number;
  /** 1 when the image fits, otherwise the uniform downscale factor. */
  scale: number;
}

/**
 * Centers an image in a document. Images that fit keep their exact pixels
 * (scale 1); larger images are uniformly scaled down to fit inside.
 */
export function fitPlacement(
  imgW: number,
  imgH: number,
  docW: number,
  docH: number,
): ImagePlacement {
  const safeW = Math.max(1, imgW);
  const safeH = Math.max(1, imgH);
  const scale = Math.min(1, docW / safeW, docH / safeH);
  const drawW = Math.max(1, Math.round(safeW * scale));
  const drawH = Math.max(1, Math.round(safeH * scale));

  return {
    x: Math.round((docW - drawW) * 0.5),
    y: Math.round((docH - drawH) * 0.5),
    scale,
  };
}
