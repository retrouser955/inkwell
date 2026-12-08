/**
 * Shared image file decoding. Pure TS: no Svelte and no Tauri.
 *
 * Layers and reference windows both decode through `decodeImageFile`, so the
 * size limits and downscaling behavior stay identical for every import path.
 * Oversized images are downscaled during decoding, so no canvas is ever
 * allocated above the supported limits.
 */

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_SIDE = 8192;
const MAX_PIXELS = 33_000_000;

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
