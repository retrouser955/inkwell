import { isTauri } from "./platform";

export type ExportKind = "png" | "jpg" | "project";

const EXTENSIONS: Record<ExportKind, string> = {
  png: "png",
  jpg: "jpg",
  project: "inkwell",
};

export async function saveExportFile(
  baseName: string,
  bytes: Uint8Array,
  kind: ExportKind,
): Promise<string | null> {
  if (isTauri()) {
    return (await import("./exports.tauri")).saveExportFile(
      baseName,
      bytes,
      kind,
    );
  }
  return (await import("./exports.web")).saveExportFile(
    baseName,
    bytes,
    kind,
  );
}

export async function pickProjectFile(): Promise<Uint8Array | null> {
  if (isTauri()) return (await import("./exports.tauri")).pickProjectFile();
  return (await import("./exports.web")).pickProjectFile();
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
