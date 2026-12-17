/**
 * IndexedDB project storage for browser builds. Mirrors the desktop adapter:
 * project metadata and thumbnails live in one store, the `.inkwell` zip bytes
 * in another, and every multi-store write commits in one transaction.
 */

import type { Document } from "$lib/engine/document";
import { loadFromBytes } from "$lib/engine/project/deserialize";
import { makeThumbnail, saveToBytes } from "$lib/engine/project/serialize";
import {
  openDb,
  PROJECTS_STORE,
  PROJECT_FILES_STORE,
  REFERENCE_FILES_STORE,
  request,
  runTransaction,
} from "./idb";
import type {
  LoadedProject,
  ProjectMeta,
  ProjectSummary,
  SaveProjectMeta,
} from "./types";

interface ProjectRecord extends ProjectMeta {
  thumbnail: Uint8Array | null;
}

interface ReferenceRecord {
  projectId: string;
  name: string;
  bytes: Uint8Array;
}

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
    const record: ProjectRecord = { ...projectMeta, thumbnail };

    const db = await openDb();
    await runTransaction(
      db,
      [PROJECTS_STORE, PROJECT_FILES_STORE],
      "readwrite",
      (tx) => {
        tx.objectStore(PROJECTS_STORE).put(record);
        tx.objectStore(PROJECT_FILES_STORE).put(bytes, meta.id);
      },
    );

    return projectMeta;
  } catch (error) {
    throw new Error(`Could not save the project: ${messageOf(error)}`);
  }
}

export async function loadProject(id: string): Promise<LoadedProject> {
  assertProjectId(id);

  const db = await openDb();
  const tx = db.transaction(
    [PROJECTS_STORE, PROJECT_FILES_STORE],
    "readonly",
  );
  const recordRequest = request<unknown>(
    tx.objectStore(PROJECTS_STORE).get(id),
  );
  const bytesRequest = request<unknown>(
    tx.objectStore(PROJECT_FILES_STORE).get(id),
  );
  const [rawRecord, rawBytes] = await Promise.all([
    recordRequest,
    bytesRequest,
  ]);

  if (!(rawBytes instanceof Uint8Array)) {
    throw new Error("This project file is missing.");
  }

  const { doc, meta: manifest } = await loadFromBytes(rawBytes);

  // The metadata record carries the display name, which can change without
  // rewriting the zip. A corrupt or missing record falls back to the manifest.
  let stored: ProjectRecord | null = null;
  if (rawRecord !== undefined) {
    stored = parseRecord(rawRecord);
    if (stored === null) {
      console.warn(`[projects] Ignoring invalid metadata for "${id}".`);
    }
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

export async function listProjects(): Promise<ProjectSummary[]> {
  const db = await openDb();
  const tx = db.transaction(
    [PROJECTS_STORE, PROJECT_FILES_STORE],
    "readonly",
  );
  const records = await request<unknown[]>(
    tx.objectStore(PROJECTS_STORE).getAll(),
  );
  const fileKeys = await request<IDBValidKey[]>(
    tx.objectStore(PROJECT_FILES_STORE).getAllKeys(),
  );

  const ids = new Set(
    fileKeys.filter((key): key is string => typeof key === "string"),
  );
  const projects: ProjectSummary[] = [];

  for (const raw of records) {
    const record = parseRecord(raw);
    if (record === null) {
      console.warn("[projects] Skipping corrupt project metadata.");
      continue;
    }
    if (!ids.has(record.id)) {
      console.warn(
        `[projects] Skipping project "${record.id}": project file is missing.`,
      );
      continue;
    }

    projects.push({ ...metaOf(record), thumbnail: record.thumbnail });
  }

  projects.sort(
    (a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt),
  );

  return projects;
}

export async function deleteProject(id: string): Promise<boolean> {
  assertProjectId(id);

  const db = await openDb();
  const readTx = db.transaction(
    [PROJECTS_STORE, PROJECT_FILES_STORE, REFERENCE_FILES_STORE],
    "readonly",
  );
  const recordKey = request<IDBValidKey | undefined>(
    readTx.objectStore(PROJECTS_STORE).getKey(id),
  );
  const fileKey = request<IDBValidKey | undefined>(
    readTx.objectStore(PROJECT_FILES_STORE).getKey(id),
  );
  const referenceKeys = request<IDBValidKey[]>(
    readTx
      .objectStore(REFERENCE_FILES_STORE)
      .index("projectId")
      .getAllKeys(IDBKeyRange.only(id)),
  );
  const [storedRecord, storedFile, keys] = await Promise.all([
    recordKey,
    fileKey,
    referenceKeys,
  ]);

  if (storedRecord === undefined && storedFile === undefined) return false;

  try {
    await runTransaction(
      db,
      [PROJECTS_STORE, PROJECT_FILES_STORE, REFERENCE_FILES_STORE],
      "readwrite",
      (tx) => {
        tx.objectStore(PROJECTS_STORE).delete(id);
        tx.objectStore(PROJECT_FILES_STORE).delete(id);
        const refStore = tx.objectStore(REFERENCE_FILES_STORE);
        for (const key of keys) refStore.delete(key);
      },
    );
    return true;
  } catch (error) {
    throw new Error(`Could not delete the project: ${messageOf(error)}`);
  }
}

export async function renameProject(
  id: string,
  name: string,
): Promise<ProjectMeta> {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new Error("Project name cannot be empty.");
  }
  assertProjectId(id);

  const db = await openDb();

  try {
    const record = await readRecord(db, id);
    if (record === null) {
      throw new Error("Project metadata is missing or corrupt.");
    }

    const next: ProjectRecord = { ...record, name: trimmed };
    await runTransaction(db, [PROJECTS_STORE], "readwrite", (tx) => {
      tx.objectStore(PROJECTS_STORE).put(next);
    });

    return metaOf(next);
  } catch (error) {
    throw new Error(`Could not rename the project: ${messageOf(error)}`);
  }
}

export async function duplicateProject(id: string): Promise<ProjectMeta> {
  assertProjectId(id);

  const db = await openDb();

  try {
    const readTx = db.transaction(
      [PROJECTS_STORE, PROJECT_FILES_STORE, REFERENCE_FILES_STORE],
      "readonly",
    );
    const recordRequest = request<unknown>(
      readTx.objectStore(PROJECTS_STORE).get(id),
    );
    const bytesRequest = request<unknown>(
      readTx.objectStore(PROJECT_FILES_STORE).get(id),
    );
    const referencesRequest = request<unknown[]>(
      readTx
        .objectStore(REFERENCE_FILES_STORE)
        .index("projectId")
        .getAll(IDBKeyRange.only(id)),
    );
    const [rawRecord, rawBytes, rawReferences] = await Promise.all([
      recordRequest,
      bytesRequest,
      referencesRequest,
    ]);

    const source = parseRecord(rawRecord);
    if (source === null) {
      throw new Error("Project metadata is missing or corrupt.");
    }
    if (!(rawBytes instanceof Uint8Array)) {
      throw new Error("This project file is missing.");
    }

    const newId = crypto.randomUUID();
    const now = new Date().toISOString();
    const copy: ProjectRecord = {
      id: newId,
      name: `${source.name} copy`,
      createdAt: now,
      modifiedAt: now,
      width: source.width,
      height: source.height,
      thumbnail: source.thumbnail,
    };
    const references = rawReferences.filter(isReferenceRecord);

    await runTransaction(
      db,
      [PROJECTS_STORE, PROJECT_FILES_STORE, REFERENCE_FILES_STORE],
      "readwrite",
      (tx) => {
        tx.objectStore(PROJECTS_STORE).put(copy);
        tx.objectStore(PROJECT_FILES_STORE).put(rawBytes, newId);
        const refStore = tx.objectStore(REFERENCE_FILES_STORE);
        for (const reference of references) {
          refStore.put({
            projectId: newId,
            name: reference.name,
            bytes: reference.bytes,
          });
        }
      },
    );

    return metaOf(copy);
  } catch (error) {
    throw new Error(`Could not duplicate the project: ${messageOf(error)}`);
  }
}

async function readRecord(
  db: IDBDatabase,
  id: string,
): Promise<ProjectRecord | null> {
  const tx = db.transaction(PROJECTS_STORE, "readonly");
  const raw = await request<unknown>(tx.objectStore(PROJECTS_STORE).get(id));
  if (raw === undefined) return null;
  return parseRecord(raw);
}

function parseRecord(value: unknown): ProjectRecord | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const id = record.id;
  const name = record.name;
  const createdAt = record.createdAt;
  const modifiedAt = record.modifiedAt;
  const width = record.width;
  const height = record.height;

  if (typeof id !== "string" || id.length === 0) return null;
  if (typeof name !== "string" || name.length === 0) return null;
  if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) {
    return null;
  }
  if (typeof modifiedAt !== "string" || Number.isNaN(Date.parse(modifiedAt))) {
    return null;
  }
  if (typeof width !== "number" || !Number.isInteger(width) || width <= 0) {
    return null;
  }
  if (typeof height !== "number" || !Number.isInteger(height) || height <= 0) {
    return null;
  }

  const thumbnail =
    record.thumbnail instanceof Uint8Array ? record.thumbnail : null;

  return { id, name, createdAt, modifiedAt, width, height, thumbnail };
}

function metaOf(record: ProjectRecord): ProjectMeta {
  return {
    id: record.id,
    name: record.name,
    createdAt: record.createdAt,
    modifiedAt: record.modifiedAt,
    width: record.width,
    height: record.height,
  };
}

function isReferenceRecord(value: unknown): value is ReferenceRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.projectId === "string" &&
    typeof record.name === "string" &&
    record.bytes instanceof Uint8Array
  );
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
