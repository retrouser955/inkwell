/**
 * Browser export and project-import helpers. Exports trigger a normal file
 * download; project import reads a user-picked file through a hidden input.
 */

import { exportFileName, type ExportKind } from "./exports";

const MIME_TYPES: Record<ExportKind, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  project: "application/octet-stream",
};

export async function saveExportFile(
  baseName: string,
  bytes: Uint8Array,
  kind: ExportKind,
): Promise<string> {
  const fileName = exportFileName(baseName, kind);
  const blob = new Blob([new Uint8Array(bytes)], { type: MIME_TYPES[kind] });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.append(anchor);

  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return fileName;
}

export async function pickProjectFile(): Promise<Uint8Array | null> {
  if (typeof document === "undefined") {
    throw new Error("File import is not available here.");
  }

  return new Promise<Uint8Array | null>((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".inkwell,application/zip,application/octet-stream";
    input.style.display = "none";

    let settled = false;

    const cleanup = () => {
      input.remove();
      window.removeEventListener("focus", handleWindowFocus);
    };

    const finish = (value: Uint8Array | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const handleWindowFocus = () => {
      // Some browsers do not fire a cancel event for file inputs. Give the
      // change event a moment, then treat an empty selection as a cancel.
      setTimeout(() => {
        if (settled) return;
        if (!input.files || input.files.length === 0) finish(null);
      }, 300);
    };

    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) {
        finish(null);
        return;
      }
      file
        .arrayBuffer()
        .then((buffer) => finish(new Uint8Array(buffer)), fail);
    });
    input.addEventListener("cancel", () => finish(null));
    window.addEventListener("focus", handleWindowFocus);

    document.body.append(input);
    input.click();
  });
}
