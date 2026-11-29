/**
 * Image import decoding and placement. Pure TS: no Svelte and no Tauri.
 *
 * Oversized images are downscaled during decoding so no canvas is ever
 * allocated above the supported limits. Callers always receive a canvas that
 * already fits, then place it into a document with `fitPlacement`.
 */

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_SIDE = 8192;
const MAX_PIXELS = 33_000_000;

export interface ImagePlacement {
  /** Document coordinate of the placed image's top-left corner. */
  x: number;
  y: number;
  /** 1 when the image fits, otherwise the uniform downscale factor. */
  scale: number;
}

/**
 * Decodes an image file into an OffscreenCanvas, downscaling anything that
 * exceeds 8192 px on a side or 33 million total pixels. Throws a
 * user-readable Error on any failure.
 */
export async function decodeImageFile(file: File): Promise<OffscreenCanvas> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error("Image is larger than 50 MB");
  }

  let bitmap: ImageBitmap | null = null;

  try {
    bitmap = await createImageBitmap(file);

    const width = bitmap.width;
    const height = bitmap.height;
    if (width <= 0 || height <= 0) {
      throw new Error("Image has no pixels");
    }

    if (
      width > MAX_SIDE ||
      height > MAX_SIDE ||
      width * height > MAX_PIXELS
    ) {
      const scale = Math.min(
        1,
        MAX_SIDE / width,
        MAX_SIDE / height,
        Math.sqrt(MAX_PIXELS / (width * height)),
      );
      const resizeWidth = Math.max(1, Math.floor(width * scale));
      const resizeHeight = Math.max(1, Math.floor(height * scale));
      const resized = await createImageBitmap(file, {
        resizeWidth,
        resizeHeight,
        resizeQuality: "high",
      });
      bitmap.close();
      bitmap = resized;
    }

    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image needs a 2D context");

    context.drawImage(bitmap, 0, 0);
    return canvas;
  } catch {
    throw new Error("Could not read image");
  } finally {
    bitmap?.close();
  }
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
