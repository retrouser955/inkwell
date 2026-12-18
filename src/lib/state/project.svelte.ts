import { saveCloudProject } from "$lib/cloud/projects";
import type { Document } from "$lib/engine/document";
import { saveProject } from "$lib/storage/projects";
import type { ProjectMeta } from "$lib/storage/projects";
import { auth } from "./auth.svelte";

const AUTOSAVE_DELAY_MS = 4000;
const CLOUD_AUTOSAVE_DELAY_MS = 15000;
const STROKE_RETRY_DELAY_MS = 1000;

/**
 * Tracks the open project and saves it automatically four seconds after the
 * last document change. Saves never overlap; a change that arrives during a
 * save queues one follow-up save.
 */
export class ProjectState {
  currentId = $state("");
  name = $state("Untitled");
  dirty = $state(false);
  saving = $state(false);
  lastSavedAt = $state<string | null>(null);
  error = $state("");
  cloud = $state(false);
  readOnly = $state(false);

  private document: Document | null = null;
  private createdAt = "";
  private unsubscribe: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queued = false;
  private fileBusy = false;
  private changeVersion = 0;
  private session = 0;
  private idlePromise: Promise<void> | null = null;
  private idleResolve: (() => void) | null = null;

  /** Starts tracking a brand-new, never-saved document. */
  attachNew(document: Document): void {
    this.attach(document, {
      id: crypto.randomUUID(),
      name: "Untitled",
      createdAt: new Date().toISOString(),
      modifiedAt: "",
      width: document.width,
      height: document.height,
    });
    this.lastSavedAt = null;
  }

  /** Starts tracking a document that already exists on disk. */
  attachLoaded(document: Document, meta: ProjectMeta): void {
    this.attach(document, meta);
    this.lastSavedAt = meta.modifiedAt;
  }

  /** Starts tracking a PocketBase cloud project (viewers are read-only). */
  attachCloud(
    document: Document,
    meta: ProjectMeta,
    readOnly: boolean,
  ): void {
    this.attach(document, meta);
    this.cloud = true;
    this.readOnly = readOnly;
    this.lastSavedAt = meta.modifiedAt;
  }

  /** Updates the display name used by the next save. */
  setName(name: string): void {
    const trimmed = name.trim();
    if (trimmed.length > 0) this.name = trimmed;
  }

  /** Creation timestamp, used when exporting the project zip. */
  get createdAtIso(): string {
    return this.createdAt;
  }

  /** Marks the document as changed so the autosave picks it up. */
  touch(): void {
    if (!this.document) return;
    this.handleDocumentChange();
  }

  /**
   * Saves pending changes and waits for any running save. Resolves true when
   * nothing is left unsaved; false when the save failed.
   */
  async flush(): Promise<boolean> {
    if (this.saving || this.fileBusy) {
      await this.waitForIdle();
    }
    // No workspace has been mounted yet (for example the gallery is still
    // open at startup): there is nothing to save.
    if (!this.document) return true;
    if (!this.dirty) return true;
    return this.saveNow();
  }

  /** Stops watching the document and cancels any pending autosave. */
  detach(): void {
    this.session++;

    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    window.removeEventListener(
      "visibilitychange",
      this.handleVisibilityChange,
    );
    window.removeEventListener("pagehide", this.handlePageHide);

    this.unsubscribe?.();
    this.unsubscribe = null;
    this.document = null;
    this.currentId = "";
    this.name = "Untitled";
    this.lastSavedAt = null;
    this.queued = false;
    this.dirty = false;
    this.saving = false;
    this.error = "";
    this.cloud = false;
    this.readOnly = false;
    this.markIdle();
  }

  /** Saves now, queuing one follow-up save if another is already running. */
  async saveNow(): Promise<boolean> {
    const document = this.document;
    if (!document) return false;

    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.saving) {
      this.queued = true;
      return false;
    }

    // A save from the previous document may still be writing files. Wait for
    // it before starting another one so two saves never run at once.
    if (this.fileBusy) {
      this.queued = true;
      return false;
    }

    if (document.floatingSelection) {
      document.commitTransform();
      if (this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
      }
    }

    if (!this.dirty) return true;

    const session = this.session;
    const version = this.changeVersion;
    const id = this.currentId;
    const name = this.name;
    const createdAt = this.createdAt;

    this.fileBusy = true;
    this.saving = true;
    this.error = "";

    let saved = false;

    try {
      const meta = this.cloud
        ? await saveCloudProject(
            document,
            { id, name, createdAt },
            auth.token,
          )
        : await saveProject(document, { id, name, createdAt });
      if (this.session !== session) return false;

      this.lastSavedAt = meta.modifiedAt;
      this.dirty = this.changeVersion !== version;
      saved = true;
    } catch (error) {
      if (this.session === session) {
        this.error = error instanceof Error ? error.message : String(error);
        this.dirty = true;
      }
    } finally {
      this.fileBusy = false;

      if (this.session === session) {
        this.saving = false;

        if (this.queued) {
          this.queued = false;
          if (this.changeVersion !== version) {
            void this.saveNow();
          }
        }
      } else if (this.queued) {
        // The document changed while the previous save was finishing. Honour
        // the request against the new document.
        this.queued = false;
        void this.saveNow();
      }

      this.markIdle();
    }

    return saved;
  }

  private waitForIdle(): Promise<void> {
    if (!this.saving && !this.fileBusy) return Promise.resolve();

    this.idlePromise ??= new Promise<void>((resolve) => {
      this.idleResolve = resolve;
    });
    return this.idlePromise;
  }

  private markIdle(): void {
    if (this.saving || this.fileBusy) return;

    const resolve = this.idleResolve;
    this.idlePromise = null;
    this.idleResolve = null;
    resolve?.();
  }

  private attach(document: Document, meta: ProjectMeta): void {
    this.detach();

    this.document = document;
    this.currentId = meta.id;
    this.name = meta.name;
    this.createdAt = meta.createdAt;
    this.dirty = false;
    this.saving = false;
    this.lastSavedAt = null;
    this.error = "";
    this.cloud = false;
    this.readOnly = false;
    this.changeVersion = 0;
    this.queued = false;

    this.unsubscribe = document.onChange(() => this.handleDocumentChange());
    window.addEventListener(
      "visibilitychange",
      this.handleVisibilityChange,
    );
    window.addEventListener("pagehide", this.handlePageHide);
  }

  private handleDocumentChange(): void {
    // Remote collaborator tiles/metadata repaint locally but should not mark
    // this user's project dirty or trigger another cloud save/notify loop.
    if (this.document?.changeIsRemote) return;

    this.changeVersion++;
    this.dirty = true;

    // Never autosave the intermediate lifted state. A manual save commits
    // first; the commit's final change schedules the next autosave.
    if (this.document?.floatingSelection) {
      if (this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      return;
    }

    this.scheduleAutoSave();
  }

  private scheduleAutoSave(delay?: number): void {
    if (this.timer !== null) clearTimeout(this.timer);

    const wait =
      delay ?? (this.cloud ? CLOUD_AUTOSAVE_DELAY_MS : AUTOSAVE_DELAY_MS);
    this.timer = setTimeout(() => {
      this.timer = null;
      // Never encode a layer mid-stroke. The stroke commit emits a change
      // event that reschedules the normal delay; this retry covers a stroke
      // that stays active without emitting.
      const document = this.document;
      if (document && document.strokeActive) {
        this.scheduleAutoSave(STROKE_RETRY_DELAY_MS);
        return;
      }
      void this.saveNow();
    }, wait);
  }

  private readonly handleVisibilityChange = () => {
    if (document.visibilityState === "hidden") void this.saveNow();
  };

  private readonly handlePageHide = () => {
    void this.saveNow();
  };
}

export const project = new ProjectState();
