/**
 * On-disk format for floating reference windows. Pure TS: no Svelte and no
 * Tauri. References are stored beside the project zip, never inside it.
 *
 * Layout: `<project folder>/references/references.json` plus one image file per
 * reference (`<id>.<ext>`), containing the original blob bytes.
 */

export const REFERENCES_VERSION = 1;
export const REFERENCES_DIR = "references";
export const REFERENCES_FILE = "references.json";

/** Everything restored into a window except the image bytes. */
export interface ReferenceLayout {
  id: string;
  name: string;
  /** Window rect in CSS pixels, including the header strip. */
  x: number;
  y: number;
  w: number;
  h: number;
  viewZoom: number;
  viewPanX: number;
  viewPanY: number;
  opacity: number;
  flipX: boolean;
  grayscale: boolean;
  locked: boolean;
  minimized: boolean;
  z: number;
}

export interface StoredReference extends ReferenceLayout {
  /** File name inside the references folder. */
  file: string;
}

/** A decoded reference file entry handed to the state for restoring. */
export interface ReferenceFileEntry {
  meta: StoredReference;
  blob: Blob;
}

/** A live reference the storage layer should write. */
export interface ReferenceSaveItem extends ReferenceLayout {
  blob: Blob;
}

export function serializeReferences(
  references: readonly StoredReference[],
): string {
  return JSON.stringify(
    { version: REFERENCES_VERSION, references },
    null,
    2,
  );
}

/**
 * Parses references.json. Returns null when the whole file is unusable (bad
 * JSON or an unsupported version), and skips individually broken entries with
 * a console warning so one bad window cannot break the rest.
 */
export function parseReferencesFile(text: string): StoredReference[] | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }

  if (!isRecord(data)) return null;
  if (data.version !== REFERENCES_VERSION) return null;
  if (!Array.isArray(data.references)) return null;

  const references: StoredReference[] = [];
  for (const entry of data.references) {
    const reference = parseReference(entry);
    if (reference) {
      references.push(reference);
    } else {
      console.warn("[references] Skipping an invalid reference entry.");
    }
  }
  return references;
}

export function referenceExtension(blob: Blob, name: string): string {
  switch (blob.type.toLowerCase()) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    default:
      break;
  }

  const match = /\.([a-z0-9]+)$/i.exec(name);
  const extension = match ? match[1].toLowerCase() : "";
  if (extension === "png" || extension === "jpg" || extension === "webp") {
    return extension;
  }
  if (extension === "jpeg") return "jpg";
  return "png";
}

export function referenceMimeType(file: string): string {
  const lower = file.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  return "image/png";
}

/** Rejects anything that could escape the references folder. */
export function isSafeReferenceFileName(file: string): boolean {
  return (
    file.length > 0 &&
    file !== "." &&
    file !== ".." &&
    !file.includes("/") &&
    !file.includes("\\") &&
    !file.includes("\0")
  );
}

function parseReference(value: unknown): StoredReference | null {
  if (!isRecord(value)) return null;

  const id =
    typeof value.id === "string" && /^[A-Za-z0-9_-]+$/.test(value.id)
      ? value.id
      : "";
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const file = typeof value.file === "string" ? value.file : "";
  if (id.length === 0 || name.length === 0) return null;
  if (!isSafeReferenceFileName(file)) return null;

  const x = finiteNumber(value.x);
  const y = finiteNumber(value.y);
  const w = finiteNumber(value.w);
  const h = finiteNumber(value.h);
  const viewZoom = finiteNumber(value.viewZoom);
  const viewPanX = finiteNumber(value.viewPanX);
  const viewPanY = finiteNumber(value.viewPanY);
  const opacity = finiteNumber(value.opacity);
  const z = finiteNumber(value.z);

  if (
    x === null ||
    y === null ||
    w === null ||
    h === null ||
    viewZoom === null ||
    viewPanX === null ||
    viewPanY === null ||
    opacity === null ||
    z === null ||
    w <= 0 ||
    h <= 0 ||
    viewZoom <= 0
  ) {
    return null;
  }

  if (
    typeof value.flipX !== "boolean" ||
    typeof value.grayscale !== "boolean" ||
    typeof value.locked !== "boolean" ||
    typeof value.minimized !== "boolean"
  ) {
    return null;
  }

  return {
    id,
    name,
    file,
    x,
    y,
    w,
    h,
    viewZoom,
    viewPanX,
    viewPanY,
    opacity,
    flipX: value.flipX,
    grayscale: value.grayscale,
    locked: value.locked,
    minimized: value.minimized,
    z,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
