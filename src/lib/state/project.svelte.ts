import type { Document } from "$lib/engine/document";
import {
  listProjects,
  loadProject,
  saveProject,
} from "$lib/storage/projects";
import type { LoadedProject, ProjectMeta } from "$lib/storage/projects";

const AUTOSAVE_DELAY_MS = 4000;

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

  private document: Document | null = null;
  private createdAt = "";
  private unsubscribe: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queued = false;
  private fileBusy = false;
  private changeVersion = 0;
  private session = 0;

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
      const meta = await saveProject(document, { id, name, createdAt });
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
    }

    return saved;
  }

  /** Loads the most recently modified project, if any. */
  async loadLastProject(): Promise<LoadedProject | null> {
    const projects = await listProjects();
    if (projects.length === 0) return null;
    return loadProject(projects[0].id);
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
    this.changeVersion++;
    this.dirty = true;
    this.scheduleAutoSave();
  }

  private scheduleAutoSave(): void {
    if (this.timer !== null) clearTimeout(this.timer);

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.saveNow();
    }, AUTOSAVE_DELAY_MS);
  }

  private readonly handleVisibilityChange = () => {
    if (document.visibilityState === "hidden") void this.saveNow();
  };

  private readonly handlePageHide = () => {
    void this.saveNow();
  };
}

export const project = new ProjectState();
