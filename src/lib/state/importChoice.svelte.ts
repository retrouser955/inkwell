/**
 * Remembered destination for imported images. UI-only state: the engine never
 * reads it. When a target is remembered the import chooser is skipped and
 * files go straight to that destination.
 */

export type ImportTarget = "layer" | "reference";

const STORAGE_KEY = "inkwell.importTarget";

function isImportTarget(value: unknown): value is ImportTarget {
  return value === "layer" || value === "reference";
}

class ImportChoiceState {
  /** Saved target, or null when every import should show the chooser. */
  remembered = $state<ImportTarget | null>(null);

  constructor() {
    this.restore();
  }

  remember(target: ImportTarget): void {
    this.remembered = target;
    this.persist(target);
  }

  /** Makes imports ask again. */
  reset(): void {
    this.remembered = null;
    if (typeof localStorage === "undefined") return;

    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage may be full or blocked; the session still works.
    }
  }

  private restore(): void {
    if (typeof localStorage === "undefined") return;

    try {
      const stored: unknown = localStorage.getItem(STORAGE_KEY);
      if (isImportTarget(stored)) this.remembered = stored;
    } catch {
      // Ignore missing, blocked, or malformed storage.
    }
  }

  private persist(target: ImportTarget): void {
    if (typeof localStorage === "undefined") return;

    try {
      localStorage.setItem(STORAGE_KEY, target);
    } catch {
      // Storage may be full or blocked; the session still works.
    }
  }
}

export const importChoice = new ImportChoiceState();
