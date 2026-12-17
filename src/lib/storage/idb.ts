/** Shared IndexedDB plumbing for the browser storage adapters. */

export const DB_NAME = "inkwell";
export const DB_VERSION = 1;
export const PROJECTS_STORE = "projects";
export const PROJECT_FILES_STORE = "projectFiles";
export const REFERENCE_FILES_STORE = "referenceFiles";

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  if (typeof indexedDB === "undefined") {
    return Promise.reject(
      new Error("IndexedDB is not available in this browser."),
    );
  }

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      dbPromise = null;
      reject(error);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(PROJECTS_STORE)) {
        db.createObjectStore(PROJECTS_STORE, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(PROJECT_FILES_STORE)) {
        db.createObjectStore(PROJECT_FILES_STORE);
      }
      if (!db.objectStoreNames.contains(REFERENCE_FILES_STORE)) {
        const store = db.createObjectStore(REFERENCE_FILES_STORE, {
          keyPath: ["projectId", "name"],
        });
        store.createIndex("projectId", "projectId", { unique: false });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error("Could not open browser storage."));
    };
  });

  return dbPromise;
}

export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error("IndexedDB request failed."));
  });
}

/**
 * Runs a read/write body inside one transaction and resolves only once the
 * transaction commits, so multi-store writes are atomic. The body must only
 * schedule requests, never await: awaiting would let the transaction close.
 */
export function runTransaction<T>(
  db: IDBDatabase,
  stores: readonly string[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => T,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction([...stores], mode);
    } catch (error) {
      reject(error);
      return;
    }

    let result!: T;
    let settled = false;

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    tx.onerror = () =>
      fail(tx.error ?? new Error("IndexedDB transaction failed."));
    tx.onabort = () =>
      fail(tx.error ?? new Error("IndexedDB transaction was aborted."));

    try {
      result = body(tx);
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // The transaction may already have finished or aborted.
      }
      fail(error);
    }
  });
}
