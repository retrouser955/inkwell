/** Cropped pixels copied from a selection. Shared across documents. */
export interface SelectionClipboard {
  canvas: OffscreenCanvas;
  width: number;
  height: number;
}

let clipboard: SelectionClipboard | null = null;

export function getSelectionClipboard(): SelectionClipboard | null {
  return clipboard;
}

export function setSelectionClipboard(canvas: OffscreenCanvas): void {
  clipboard = {
    canvas,
    width: canvas.width,
    height: canvas.height,
  };
}

/** Best-effort PNG write; browsers without clipboard image support are ignored. */
export function writeSelectionPngToSystemClipboard(
  canvas: OffscreenCanvas,
): void {
  void (async () => {
    try {
      if (
        typeof navigator === "undefined" ||
        !navigator.clipboard ||
        typeof navigator.clipboard.write !== "function" ||
        typeof ClipboardItem === "undefined"
      ) {
        return;
      }

      const blob = await canvas.convertToBlob({ type: "image/png" });
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
    } catch {
      // Clipboard permissions and support vary; copying still works in-app.
    }
  })();
}
