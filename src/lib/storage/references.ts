import type {
  ReferenceFileEntry,
  ReferenceSaveItem,
} from "$lib/engine/references/format";
import { isTauri } from "./platform";

export async function saveReferences(
  projectId: string,
  items: readonly ReferenceSaveItem[],
): Promise<void> {
  if (isTauri()) {
    return (await import("./references.tauri")).saveReferences(
      projectId,
      items,
    );
  }
  return (await import("./references.web")).saveReferences(projectId, items);
}

export async function loadReferences(
  projectId: string,
): Promise<ReferenceFileEntry[]> {
  if (isTauri()) {
    return (await import("./references.tauri")).loadReferences(projectId);
  }
  return (await import("./references.web")).loadReferences(projectId);
}
