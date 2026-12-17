import type { Document } from "$lib/engine/document";
import { isTauri } from "./platform";
import type {
  LoadedProject,
  ProjectMeta,
  ProjectSummary,
  SaveProjectMeta,
} from "./types";

export type {
  LoadedProject,
  ProjectMeta,
  ProjectSummary,
  SaveProjectMeta,
} from "./types";

export async function saveProject(
  doc: Document,
  meta: SaveProjectMeta,
): Promise<ProjectMeta> {
  if (isTauri()) {
    return (await import("./projects.tauri")).saveProject(doc, meta);
  }
  return (await import("./projects.web")).saveProject(doc, meta);
}

export async function loadProject(id: string): Promise<LoadedProject> {
  if (isTauri()) return (await import("./projects.tauri")).loadProject(id);
  return (await import("./projects.web")).loadProject(id);
}

export async function listProjects(): Promise<ProjectSummary[]> {
  if (isTauri()) return (await import("./projects.tauri")).listProjects();
  return (await import("./projects.web")).listProjects();
}

export async function deleteProject(id: string): Promise<boolean> {
  if (isTauri()) return (await import("./projects.tauri")).deleteProject(id);
  return (await import("./projects.web")).deleteProject(id);
}

export async function renameProject(
  id: string,
  name: string,
): Promise<ProjectMeta> {
  if (isTauri()) {
    return (await import("./projects.tauri")).renameProject(id, name);
  }
  return (await import("./projects.web")).renameProject(id, name);
}

export async function duplicateProject(id: string): Promise<ProjectMeta> {
  if (isTauri()) {
    return (await import("./projects.tauri")).duplicateProject(id);
  }
  return (await import("./projects.web")).duplicateProject(id);
}
