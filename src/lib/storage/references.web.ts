/**
 * IndexedDB persistence for floating reference windows in browser builds.
 * The logical layout matches the desktop adapter: `references.json` plus one
 * `<id>.<ext>` file per window, all keyed by project id.
 */

import {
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
  openDb,
  REFERENCE_FILES_STORE,
  request,
  runTransaction,
} from "./idb";

interface ReferenceFileRecord {
  projectId: string;
  name: string;
  bytes: Uint8Array;
}

export async function saveReferences(
  projectId: string,
  items: readonly ReferenceSaveItem[],
): Promise<void> {
  const stored: StoredReference[] = [];
  const writes: ReferenceFileRecord[] = [];

  for (const item of items) {
    const file = `${item.id}.${referenceExtension(item.blob, item.name)}`;
    const bytes = new Uint8Array(await item.blob.arrayBuffer());
    writes.push({ projectId, name: file, bytes });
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

  const indexText = serializeReferences(stored);
  const keep = new Set(writes.map((write) => write.name));
  keep.add(REFERENCES_FILE);

  const db = await openDb();
  const readTx = db.transaction(REFERENCE_FILES_STORE, "readonly");
  const existingKeys = await request<IDBValidKey[]>(
    readTx
      .objectStore(REFERENCE_FILES_STORE)
      .index("projectId")
      .getAllKeys(IDBKeyRange.only(projectId)),
  );
  const staleKeys = existingKeys.filter((key) => {
    const name = referenceKeyName(key);
    return name !== null && !keep.has(name);
  });

  await runTransaction(db, [REFERENCE_FILES_STORE], "readwrite", (tx) => {
    const store = tx.objectStore(REFERENCE_FILES_STORE);
    for (const write of writes) store.put(write);
    store.put({
      projectId,
      name: REFERENCES_FILE,
      bytes: new TextEncoder().encode(indexText),
    });
    for (const key of staleKeys) store.delete(key);
  });
}

export async function loadReferences(
  projectId: string,
): Promise<ReferenceFileEntry[]> {
  const db = await openDb();
  const tx = db.transaction(REFERENCE_FILES_STORE, "readonly");
  const store = tx.objectStore(REFERENCE_FILES_STORE);

  const indexRequest = request<unknown>(
    store.get([projectId, REFERENCES_FILE]),
  );
  const filesRequest = request<unknown[]>(
    store.index("projectId").getAll(IDBKeyRange.only(projectId)),
  );

  let rawIndex: unknown;
  let rawFiles: unknown[];
  try {
    [rawIndex, rawFiles] = await Promise.all([indexRequest, filesRequest]);
  } catch (error) {
    console.warn("[references] Could not read references.json:", error);
    return [];
  }

  if (rawIndex === undefined) return [];

  const indexBytes = recordBytes(rawIndex);
  if (indexBytes === null) {
    console.warn("[references] references.json is missing or corrupt; ignoring it.");
    return [];
  }

  let text: string;
  try {
    text = new TextDecoder().decode(indexBytes);
  } catch (error) {
    console.warn("[references] Could not decode references.json:", error);
    return [];
  }

  const stored = parseReferencesFile(text);
  if (!stored) {
    console.warn(
      "[references] references.json is corrupt or unsupported; ignoring it.",
    );
    return [];
  }

  const files = new Map<string, Uint8Array>();
  for (const raw of rawFiles) {
    if (typeof raw !== "object" || raw === null) continue;
    const record = raw as { name?: unknown; bytes?: unknown };
    if (typeof record.name === "string" && record.bytes instanceof Uint8Array) {
      files.set(record.name, record.bytes);
    }
  }

  const entries: ReferenceFileEntry[] = [];
  for (const meta of stored) {
    const bytes = files.get(meta.file);
    if (bytes === undefined) {
      console.warn(
        `[references] Skipping "${meta.name}": ${meta.file} is missing.`,
      );
      continue;
    }
    entries.push({
      meta,
      blob: new Blob([new Uint8Array(bytes)], {
        type: referenceMimeType(meta.file),
      }),
    });
  }

  return entries;
}

function referenceKeyName(key: IDBValidKey): string | null {
  if (!Array.isArray(key)) return null;
  const name: unknown = (key as unknown[])[1];
  return typeof name === "string" ? name : null;
}

function recordBytes(value: unknown): Uint8Array | null {
  if (typeof value !== "object" || value === null) return null;
  const bytes = (value as { bytes?: unknown }).bytes;
  return bytes instanceof Uint8Array ? bytes : null;
}
