import { appLocalDataDir, join } from "@tauri-apps/api/path";
import type { DirEntry } from "@tauri-apps/plugin-fs";
import {
  exists,
  mkdir,
  readDir,
  readFile,
  readTextFile,
  remove,
  rename,
  writeFile,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import type { Document } from "$lib/engine/document";
import { loadFromBytes } from "$lib/engine/project/deserialize";
import { makeThumbnail, saveToBytes } from "$lib/engine/project/serialize";
import { REFERENCES_DIR } from "$lib/engine/references/format";

export const PROJECTS_DIR = "projects";
export const PROJECT_FILE = "project.inkwell";
export const THUMBNAIL_FILE = "thumbnail.png";
export const META_FILE = "meta.json";

export interface ProjectMeta {
  id: string;
  name: string;
  createdAt: string;
  modifiedAt: string;
  width: number;
  height: number;
}

export interface ProjectSummary extends ProjectMeta {
  /** PNG bytes of the stored gallery thumbnail, when present. */
  thumbnail: Uint8Array | null;
}

export interface SaveProjectMeta {
  id: string;
  name: string;
  createdAt: string;
}

export interface LoadedProject {
  doc: Document;
  meta: ProjectMeta;
}

let rootPromise: Promise<string> | null = null;

function projectsRoot(): Promise<string> {
  rootPromise ??= appLocalDataDir()
    .then((base) => join(base, PROJECTS_DIR))
    .catch((error: unknown) => {
      rootPromise = null;
      throw error;
    });
  return rootPromise;
}

export async function projectDirectory(id: string): Promise<string> {
  assertProjectId(id);
  return join(await projectsRoot(), id);
}

/**
 * Saves the document and its thumbnail, then atomically replaces the previous
 * copies and updates meta.json. Nothing is written until both encodings
 * succeed, so a failed save leaves the previous project intact.
 */
export async function saveProject(
  doc: Document,
  meta: SaveProjectMeta,
): Promise<ProjectMeta> {
  assertProjectId(meta.id);

  const modifiedAt = new Date().toISOString();
  const projectMeta: ProjectMeta = {
    id: meta.id,
    name: meta.name,
    createdAt: meta.createdAt,
    modifiedAt,
    width: doc.width,
    height: doc.height,
  };

  try {
    const bytes = await saveToBytes(doc, {
      id: meta.id,
      name: meta.name,
      createdAt: meta.createdAt,
      modifiedAt,
    });
    const thumbnail = await makeThumbnail(doc);

    const directory = await projectDirectory(meta.id);
    await mkdir(directory, { recursive: true });

    await writeBytesAtomic(await join(directory, PROJECT_FILE), bytes);
    await writeBytesAtomic(await join(directory, THUMBNAIL_FILE), thumbnail);
    await writeTextAtomic(
      await join(directory, META_FILE),
      JSON.stringify(projectMeta),
    );

    return projectMeta;
  } catch (error) {
    throw new Error(`Could not save the project: ${messageOf(error)}`);
  }
}

/** Loads a project from disk. The caller owns the returned document. */
export async function loadProject(id: string): Promise<LoadedProject> {
  const directory = await projectDirectory(id);
  const projectPath = await join(directory, PROJECT_FILE);

  if (!(await exists(projectPath))) {
    throw new Error("This project file is missing.");
  }

  const bytes = await readFile(projectPath);
  const { doc, meta: manifest } = await loadFromBytes(bytes);

  // meta.json carries the display name, which can change without rewriting
  // the zip. A corrupt or missing meta.json falls back to the manifest.
  let stored: ProjectMeta | null = null;
  try {
    stored = await readMeta(directory, id);
  } catch (error) {
    console.warn(`[projects] Ignoring invalid metadata for "${id}":`, error);
  }

  const meta: ProjectMeta = {
    id,
    name: stored?.name ?? manifest.name,
    createdAt: manifest.createdAt,
    modifiedAt: stored?.modifiedAt ?? manifest.modifiedAt,
    width: manifest.width,
    height: manifest.height,
  };

  return { doc, meta };
}

/**
 * Lists project folders, newest first. Folders with a missing or malformed
 * meta.json are skipped and logged so one bad folder cannot break the gallery.
 */
export async function listProjects(): Promise<ProjectSummary[]> {
  const root = await projectsRoot();
  if (!(await exists(root))) return [];

  let entries: DirEntry[];
  try {
    entries = await readDir(root);
  } catch (error) {
    console.warn("[projects] Could not list the projects folder:", error);
    return [];
  }

  const projects: ProjectSummary[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory) continue;

    const directory = await join(root, entry.name);

    try {
      const meta = await readMeta(directory, entry.name);
      if (!(await exists(await join(directory, PROJECT_FILE)))) {
        throw new Error("project.inkwell is missing.");
      }

      let thumbnail: Uint8Array | null = null;

      try {
        const thumbnailPath = await join(directory, THUMBNAIL_FILE);
        if (await exists(thumbnailPath)) {
          thumbnail = await readFile(thumbnailPath);
        }
      } catch (error) {
        console.warn(
          `[projects] Could not read the thumbnail for "${entry.name}":`,
          error,
        );
      }

      projects.push({ ...meta, thumbnail });
    } catch (error) {
      console.warn(
        `[projects] Skipping corrupt project folder "${entry.name}":`,
        error,
      );
    }
  }

  projects.sort(
    (a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt),
  );

  return projects;
}

export async function deleteProject(id: string): Promise<boolean> {
  const directory = await projectDirectory(id);
  if (!(await exists(directory))) return false;

  try {
    await remove(directory, { recursive: true });
    return true;
  } catch (error) {
    throw new Error(`Could not delete the project: ${messageOf(error)}`);
  }
}

/** Updates the display name in meta.json without rewriting the project zip. */
export async function renameProject(
  id: string,
  name: string,
): Promise<ProjectMeta> {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new Error("Project name cannot be empty.");
  }

  const directory = await projectDirectory(id);
  const meta = await readMeta(directory, id);
  const next: ProjectMeta = { ...meta, name: trimmed };

  try {
    await writeTextAtomic(
      await join(directory, META_FILE),
      JSON.stringify(next),
    );
  } catch (error) {
    throw new Error(`Could not rename the project: ${messageOf(error)}`);
  }

  return next;
}

/** Copies the project and thumbnail into a new folder with a new id. */
export async function duplicateProject(id: string): Promise<ProjectMeta> {
  const sourceDir = await projectDirectory(id);
  const source = await readMeta(sourceDir, id);

  const newId = crypto.randomUUID();
  const destinationDir = await projectDirectory(newId);
  const now = new Date().toISOString();
  const copy: ProjectMeta = {
    id: newId,
    name: `${source.name} copy`,
    createdAt: now,
    modifiedAt: now,
    width: source.width,
    height: source.height,
  };

  try {
    await mkdir(destinationDir, { recursive: true });

    const projectBytes = await readFile(
      await join(sourceDir, PROJECT_FILE),
    );
    await writeBytesAtomic(
      await join(destinationDir, PROJECT_FILE),
      projectBytes,
    );

    const sourceThumbnail = await join(sourceDir, THUMBNAIL_FILE);
    if (await exists(sourceThumbnail)) {
      const thumbnail = await readFile(sourceThumbnail);
      await writeBytesAtomic(
        await join(destinationDir, THUMBNAIL_FILE),
        thumbnail,
      );
    }

    await writeTextAtomic(
      await join(destinationDir, META_FILE),
      JSON.stringify(copy),
    );

    await copyReferencesFolder(sourceDir, destinationDir);

    return copy;
  } catch (error) {
    throw new Error(`Could not duplicate the project: ${messageOf(error)}`);
  }
}

/**
 * Copies the references folder into a duplicated project. A project without
 * references simply has no folder to copy.
 */
async function copyReferencesFolder(
  sourceDir: string,
  destinationDir: string,
): Promise<void> {
  const source = await join(sourceDir, REFERENCES_DIR);
  if (!(await exists(source))) return;

  const destination = await join(destinationDir, REFERENCES_DIR);
  await mkdir(destination, { recursive: true });

  const entries = await readDir(source);
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const bytes = await readFile(await join(source, entry.name));
    await writeBytesAtomic(await join(destination, entry.name), bytes);
  }
}

async function readMeta(
  directory: string,
  folderId: string,
): Promise<ProjectMeta> {
  const text = await readTextFile(await join(directory, META_FILE));

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("meta.json is not valid JSON.");
  }

  const meta = parseMeta(data);
  if (meta.id !== folderId) {
    throw new Error("meta.json id does not match its folder.");
  }
  return meta;
}

function parseMeta(value: unknown): ProjectMeta {
  if (typeof value !== "object" || value === null) {
    throw new Error("meta.json is not an object.");
  }

  const record = value as Record<string, unknown>;
  const id = requireString(record.id, "id");
  const name = requireString(record.name, "name");
  const createdAt = requireDateString(record.createdAt, "createdAt");
  const modifiedAt = requireDateString(record.modifiedAt, "modifiedAt");
  const width = requirePositiveInteger(record.width, "width");
  const height = requirePositiveInteger(record.height, "height");

  return { id, name, createdAt, modifiedAt, width, height };
}

export async function writeBytesAtomic(
  destination: string,
  bytes: Uint8Array,
): Promise<void> {
  const temporary = `${destination}.tmp`;
  await writeFile(temporary, bytes);
  await replaceFile(temporary, destination);
}

export async function writeTextAtomic(
  destination: string,
  text: string,
): Promise<void> {
  const temporary = `${destination}.tmp`;
  await writeTextFile(temporary, text);
  await replaceFile(temporary, destination);
}

/**
 * rename() replaces existing files on most platforms, but some filesystems
 * refuse. Fall back to removing the old file and retrying the rename.
 */
async function replaceFile(
  temporary: string,
  destination: string,
): Promise<void> {
  try {
    await rename(temporary, destination);
  } catch (error) {
    if (!(await exists(destination))) throw error;
    await remove(destination);
    await rename(temporary, destination);
  }
}

function assertProjectId(id: string): void {
  if (
    id.length === 0 ||
    id === "." ||
    id === ".." ||
    id.includes("/") ||
    id.includes("\\") ||
    id.includes("\0")
  ) {
    throw new Error("Invalid project id.");
  }
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid project metadata: ${label}.`);
  }
  return value;
}

function requireDateString(value: unknown, label: string): string {
  const text = requireString(value, label);
  if (Number.isNaN(Date.parse(text))) {
    throw new Error(`Invalid project metadata: ${label}.`);
  }
  return text;
}

function requirePositiveInteger(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value <= 0
  ) {
    throw new Error(`Invalid project metadata: ${label}.`);
  }
  return value;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
