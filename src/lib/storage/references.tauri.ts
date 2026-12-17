/**
 * Persistence for floating reference windows. Tauri filesystem access lives
 * here; the formats and window model stay pure. References live beside the
 * project zip under `<project folder>/references/`, never inside it.
 */

import { join } from "@tauri-apps/api/path";
import {
  exists,
  mkdir,
  readDir,
  readFile,
  readTextFile,
  remove,
} from "@tauri-apps/plugin-fs";
import {
  REFERENCES_DIR,
  REFERENCES_FILE,
  parseReferencesFile,
  referenceExtension,
  referenceMimeType,
  serializeReferences,
  type ReferenceFileEntry,
  type ReferenceSaveItem,
  type StoredReference,
} from "$lib/engine/references/format";
import {
  projectDirectory,
  writeBytesAtomic,
  writeTextAtomic,
} from "./projects.tauri";

async function referencesDirectory(projectId: string): Promise<string> {
  return join(await projectDirectory(projectId), REFERENCES_DIR);
}

/**
 * Writes every reference image and the index, then deletes files for closed
 * references. Images are written through temp files and renamed, and the index
 * is written last, so a crash never points at a half-written image.
 */
export async function saveReferences(
  projectId: string,
  items: readonly ReferenceSaveItem[],
): Promise<void> {
  const directory = await referencesDirectory(projectId);
  await mkdir(directory, { recursive: true });

  const stored: StoredReference[] = [];

  for (const item of items) {
    const file = `${item.id}.${referenceExtension(item.blob, item.name)}`;
    const bytes = new Uint8Array(await item.blob.arrayBuffer());
    await writeBytesAtomic(await join(directory, file), bytes);

    stored.push({
      id: item.id,
      name: item.name,
      file,
      x: item.x,
      y: item.y,
      w: item.w,
      h: item.h,
      viewZoom: item.viewZoom,
      viewPanX: item.viewPanX,
      viewPanY: item.viewPanY,
      opacity: item.opacity,
      flipX: item.flipX,
      grayscale: item.grayscale,
      locked: item.locked,
      minimized: item.minimized,
      z: item.z,
    });
  }

  await writeTextAtomic(
    await join(directory, REFERENCES_FILE),
    serializeReferences(stored),
  );

  await removeStaleFiles(directory, new Set(stored.map((item) => item.file)));
}

/**
 * Reads the reference index and image bytes. Any missing, corrupt, or
 * unreadable reference is skipped with a console warning; callers always get a
 * usable list so a bad reference can never fail a project load.
 */
export async function loadReferences(
  projectId: string,
): Promise<ReferenceFileEntry[]> {
  const directory = await referencesDirectory(projectId);
  const indexPath = await join(directory, REFERENCES_FILE);

  let indexExists = false;
  try {
    indexExists = await exists(indexPath);
  } catch (error) {
    console.warn("[references] Could not check for references.json:", error);
    return [];
  }
  if (!indexExists) return [];

  let text: string;
  try {
    text = await readTextFile(indexPath);
  } catch (error) {
    console.warn("[references] Could not read references.json:", error);
    return [];
  }

  const stored = parseReferencesFile(text);
  if (!stored) {
    console.warn(
      "[references] references.json is corrupt or unsupported; ignoring it.",
    );
    return [];
  }

  const entries: ReferenceFileEntry[] = [];

  for (const meta of stored) {
    const filePath = await join(directory, meta.file);

    try {
      if (!(await exists(filePath))) {
        console.warn(
          `[references] Skipping "${meta.name}": ${meta.file} is missing.`,
        );
        continue;
      }

      const bytes = await readFile(filePath);
      entries.push({
        meta,
        blob: new Blob([bytes], { type: referenceMimeType(meta.file) }),
      });
    } catch (error) {
      console.warn(`[references] Skipping "${meta.name}":`, error);
    }
  }

  return entries;
}

async function removeStaleFiles(
  directory: string,
  keep: ReadonlySet<string>,
): Promise<void> {
  let entries;
  try {
    entries = await readDir(directory);
  } catch (error) {
    console.warn("[references] Could not list the references folder:", error);
    return;
  }

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    if (entry.name === REFERENCES_FILE || keep.has(entry.name)) continue;
    if (!isReferenceArtifact(entry.name)) continue;

    try {
      await remove(await join(directory, entry.name));
    } catch (error) {
      console.warn(
        `[references] Could not remove stale file "${entry.name}":`,
        error,
      );
    }
  }
}

/**
 * Only reference images, index backups, and temp files are ever deleted, so an
 * unexpected file in the folder is left alone.
 */
function isReferenceArtifact(name: string): boolean {
  if (name === `${REFERENCES_FILE}.tmp`) return true;
  return /\.(png|jpe?g|webp|tmp)$/i.test(name);
}
