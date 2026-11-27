import { downloadDir, join, pictureDir } from "@tauri-apps/api/path";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readFile, writeFile } from "@tauri-apps/plugin-fs";

export type ExportKind = "png" | "jpg" | "project";

const EXTENSIONS: Record<ExportKind, string> = {
  png: "png",
  jpg: "jpg",
  project: "inkwell",
};

/**
 * Opens the system save dialog and writes the bytes to the chosen location.
 * Returns the destination, or null when the user cancels. Android returns a
 * content URI; the fs plugin writes to it through the content resolver.
 */
export async function saveExportFile(
  baseName: string,
  bytes: Uint8Array,
  kind: ExportKind,
): Promise<string | null> {
  const fileName = exportFileName(baseName, kind);
  const filter = FILTERS[kind];
  const defaultPath = await defaultExportPath(fileName, kind);

  const path = await save({
    title: filter.title,
    defaultPath,
    filters: [{ name: filter.name, extensions: [EXTENSIONS[kind]] }],
  });

  if (path === null) return null;

  await writeFile(path, bytes);
  return path;
}

/** Lets the user pick a .inkwell file and returns its bytes, or null. */
export async function pickProjectFile(): Promise<Uint8Array | null> {
  const path = await open({
    title: "Import project",
    multiple: false,
    directory: false,
    filters: [{ name: "Inkwell project", extensions: ["inkwell"] }],
  });

  if (path === null || Array.isArray(path)) return null;
  return readFile(path);
}

export function exportFileName(
  baseName: string,
  kind: ExportKind,
): string {
  const cleaned = baseName
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
    .trim();
  const base = cleaned.length > 0 ? cleaned.slice(0, 80) : "Inkwell";
  return `${base}.${EXTENSIONS[kind]}`;
}

const FILTERS: Record<
  ExportKind,
  { title: string; name: string }
> = {
  png: { title: "Export PNG", name: "PNG image" },
  jpg: { title: "Export JPG", name: "JPG image" },
  project: { title: "Export project", name: "Inkwell project" },
};

async function defaultExportPath(
  fileName: string,
  kind: ExportKind,
): Promise<string> {
  try {
    const directory =
      kind === "project" ? await downloadDir() : await pictureDir();
    return await join(directory, fileName);
  } catch {
    return fileName;
  }
}
