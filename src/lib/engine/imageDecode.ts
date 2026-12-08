/**
 * Shared image file decoding. Pure TS: no Svelte and no Tauri.
 *
 * Layers and reference windows both decode through this module, so the file
 * limits and the downscaling path stay identical. Oversized images are
 * downscaled during decoding, so no canvas is ever allocated above the
 * supported limits.
 */

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const LAYER_MAX_SIDE = 8192;
const LAYER_MAX_PIXELS = 33_000_000;
/** References stay smaller: one 4096 px bitmap per open window. */
const REFERENCE_MAX_SIDE = 4096;
const REFERENCE_MAX_PIXELS = 4096 * 4096;

interface BitmapLimits {
  maxSide: number;
  maxPixels: number;
}

/**
 * Decodes a file into an ImageBitmap that already fits the limits. The caller
 * owns the bitmap and must close it.
 */
async function readImageBitmap(
  file: Blob,
  limits: BitmapLimits,
): Promise<ImageBitmap> {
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
      width > limits.maxSide ||
      height > limits.maxSide ||
      width * height > limits.maxPixels
    ) {
      const scale = Math.min(
        1,
        limits.maxSide / width,
        limits.maxSide / height,
        Math.sqrt(limits.maxPixels / (width * height)),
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

    return bitmap;
  } catch {
    bitmap?.close();
    throw new Error("Could not read image");
  }
}

/**
 * Decodes an image file into an OffscreenCanvas, downscaling anything that
 * exceeds 8192 px on a side or 33 million total pixels. Throws a
 * user-readable Error on any failure.
 */
export async function decodeImageFile(file: File): Promise<OffscreenCanvas> {
  const bitmap = await readImageBitmap(file, {
    maxSide: LAYER_MAX_SIDE,
    maxPixels: LAYER_MAX_PIXELS,
  });

  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image needs a 2D context");

    context.drawImage(bitmap, 0, 0);
    return canvas;
  } finally {
    bitmap.close();
  }
}

/**
 * Decodes an image blob for a reference window, capped at 4096 px per side.
 * Returns the bitmap itself; the caller owns it and must close it when the
 * reference is removed.
 */
export async function decodeImageBitmap(file: Blob): Promise<ImageBitmap> {
  return readImageBitmap(file, {
    maxSide: REFERENCE_MAX_SIDE,
    maxPixels: REFERENCE_MAX_PIXELS,
  });
}
