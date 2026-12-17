import type { Document } from "$lib/engine/document";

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
