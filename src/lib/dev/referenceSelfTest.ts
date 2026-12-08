import { Document } from "$lib/engine/document";
import type { ReferenceSaveItem } from "$lib/engine/references/format";
import { ReferenceState } from "$lib/state/references.svelte";
import {
  deleteProject,
  loadProject,
  saveProject,
} from "$lib/storage/projects";
import { loadReferences, saveReferences } from "$lib/storage/references";

const PREFIX = "[reference self-test]";

interface SelfTestResult {
  passed: number;
  failed: number;
}

/**
 * Dev-only check of reference persistence: build a project, save two windows
 * with distinct settings, reload and compare, then corrupt one image file and
 * confirm the project still opens with the other window. Cleans up its folder.
 * Needs the Tauri filesystem, so it is skipped on the web dev server.
 */
export async function runReferenceSelfTest(): Promise<SelfTestResult> {
  let passed = 0;
  let failed = 0;

  function report(ok: boolean, label: string): void {
    if (ok) {
      passed++;
      console.log(`${PREFIX} PASS ${label}`);
    } else {
      failed++;
      console.error(`${PREFIX} FAIL ${label}`);
    }
  }

  console.log(`${PREFIX} starting`);

  if (
    typeof window === "undefined" ||
    !("__TAURI_INTERNALS__" in window)
  ) {
    console.warn(`${PREFIX} SKIP (the Tauri filesystem is not available)`);
    return { passed, failed };
  }

  const id = crypto.randomUUID();

  try {
    const doc = new Document(64, 64);
    await saveProject(doc, {
      id,
      name: "Reference self-test",
      createdAt: new Date().toISOString(),
    });
    doc.dispose();

    const firstBlob = await renderPng(32, 24, "#ff6600");
    const secondBlob = await renderPng(20, 40, "#2244cc");

    const items: ReferenceSaveItem[] = [
      {
        id: crypto.randomUUID(),
        name: "photo-one.png",
        blob: firstBlob,
        x: 30,
        y: 70,
        w: 160,
        h: 120,
        viewZoom: 0.75,
        viewPanX: 12,
        viewPanY: -8,
        opacity: 0.6,
        flipX: true,
        grayscale: true,
        locked: true,
        minimized: false,
        z: 2,
      },
      {
        id: crypto.randomUUID(),
        name: "photo-two.png",
        blob: secondBlob,
        x: 220,
        y: 100,
        w: 170,
        h: 140,
        viewZoom: 1.25,
        viewPanX: -20,
        viewPanY: 10,
        opacity: 0.85,
        flipX: false,
        grayscale: false,
        locked: false,
        minimized: true,
        z: 5,
      },
    ];

    await saveReferences(id, items);
    const stored = await loadReferences(id);
    report(stored.length === 2, "two references saved and indexed");
    report(
      stored.every((entry) => entry.meta.file === `${entry.meta.id}.png`),
      "reference files use <id>.<ext>",
    );

    const reopened = await loadProject(id);
    report(
      reopened.doc.width === 64 && reopened.doc.height === 64,
      "project still opens with references",
    );
    reopened.doc.dispose();

    const restored = new ReferenceState();
    await restored.restore(stored);
    report(restored.count === 2, "both reference windows restored");

    const first = restored.items.find(
      (reference) => reference.name === "photo-one.png",
    );
    const second = restored.items.find(
      (reference) => reference.name === "photo-two.png",
    );

    report(
      first !== undefined &&
        first.x === 30 &&
        first.y === 70 &&
        first.w === 160 &&
        first.h === 120 &&
        first.viewZoom === 0.75 &&
        first.viewPanX === 12 &&
        first.viewPanY === -8 &&
        first.opacity === 0.6 &&
        first.flipX &&
        first.grayscale &&
        first.locked &&
        !first.minimized &&
        first.z === 2,
      "first window settings restored",
    );
    report(
      second !== undefined &&
        second.x === 220 &&
        second.y === 100 &&
        second.w === 170 &&
        second.h === 140 &&
        second.viewZoom === 1.25 &&
        second.viewPanX === -20 &&
        second.viewPanY === 10 &&
        second.opacity === 0.85 &&
        !second.flipX &&
        !second.grayscale &&
        !second.locked &&
        second.minimized &&
        second.z === 5,
      "second window settings restored",
    );
    report(
      first?.bitmap.width === 32 &&
        first.bitmap.height === 24 &&
        second?.bitmap.width === 20 &&
        second.bitmap.height === 40,
      "reference bitmaps decoded at their saved sizes",
    );
    restored.clear();

    // Corrupt the second image while keeping the index pointing at it.
    await saveReferences(id, [
      items[0],
      {
        ...items[1],
        blob: new Blob([new Uint8Array([1, 2, 3, 4])], {
          type: "image/png",
        }),
      },
    ]);

    const corrupted = await loadReferences(id);
    const projectWithCorruption = await loadProject(id);
    report(
      projectWithCorruption.doc.width === 64,
      "project opens with a corrupt reference",
    );
    projectWithCorruption.doc.dispose();

    const partial = new ReferenceState();
    await partial.restore(corrupted);
    report(
      partial.count === 1 && partial.items[0].name === "photo-one.png",
      "corrupt reference skipped, the other restored",
    );
    partial.clear();
  } catch (error) {
    report(false, `unexpected failure (${messageOf(error)})`);
  } finally {
    try {
      await deleteProject(id);
      const afterDelete = await loadReferences(id);
      report(afterDelete.length === 0, "deleting the project removes references");
    } catch (error) {
      report(false, `cleanup failed (${messageOf(error)})`);
    }
  }

  console.log(
    `${PREFIX} ${failed === 0 ? "ALL PASS" : `${failed} FAILED`} (${passed} checks)`,
  );

  return { passed, failed };
}

async function renderPng(
  width: number,
  height: number,
  color: string,
): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Test canvas needs a 2D context");
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return canvas.convertToBlob({ type: "image/png" });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
