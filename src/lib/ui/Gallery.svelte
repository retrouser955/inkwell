<script lang="ts">
  import { project } from "$lib/state/project.svelte";
  import {
    deleteProject,
    duplicateProject,
    listProjects,
    renameProject,
  } from "$lib/storage/projects";
  import type { ProjectSummary } from "$lib/storage/projects";
  import Logo from "./Logo.svelte";

  interface Props {
    onClose: () => void;
    onOpenProject: (id: string) => Promise<void>;
    onCreateProject: (
      name: string,
      width: number,
      height: number,
    ) => Promise<void>;
    onCurrentDeleted: () => void;
    onImportProject: () => Promise<boolean>;
  }

  let {
    onClose,
    onOpenProject,
    onCreateProject,
    onCurrentDeleted,
    onImportProject,
  }: Props = $props();

  const PRESETS = [
    { id: "1024", label: "1024 × 1024", width: 1024, height: 1024 },
    { id: "2048", label: "2048 × 2048", width: 2048, height: 2048 },
    { id: "3072x2048", label: "3072 × 2048", width: 3072, height: 2048 },
    { id: "4096", label: "4096 × 4096", width: 4096, height: 4096 },
  ] as const;

  type PresetId = (typeof PRESETS)[number]["id"] | "custom";
  type Dialog = "none" | "new" | "rename" | "delete" | "error";

  interface GalleryItem {
    project: ProjectSummary;
    thumbnailUrl: string | null;
  }

  let items = $state.raw<GalleryItem[]>([]);
  let loading = $state(true);
  let listError = $state("");
  let openingId = $state<string | null>(null);
  let creating = $state(false);
  let importing = $state(false);
  let menuId = $state<string | null>(null);
  let alive = true;

  let dialog = $state<Dialog>("none");
  let dialogMessage = $state("");
  let renameTarget = $state<ProjectSummary | null>(null);
  let renameName = $state("");
  let renameBusy = $state(false);
  let deleteTarget = $state<ProjectSummary | null>(null);
  let deleteBusy = $state(false);

  let newName = $state("Untitled");
  let presetId = $state<PresetId>("2048");
  let customWidth = $state("2048");
  let customHeight = $state("2048");

  const selectedPreset = $derived(
    PRESETS.find((preset) => preset.id === presetId) ?? null,
  );
  const newWidth = $derived(
    selectedPreset ? selectedPreset.width : Number(customWidth),
  );
  const newHeight = $derived(
    selectedPreset ? selectedPreset.height : Number(customHeight),
  );
  const dimensionsValid = $derived(
    Number.isInteger(newWidth) &&
      newWidth >= 64 &&
      newWidth <= 4096 &&
      Number.isInteger(newHeight) &&
      newHeight >= 64 &&
      newHeight <= 4096,
  );
  const memoryLabel = $derived(
    dimensionsValid ? formatBytes(newWidth * newHeight * 4) : "",
  );
  const largeCanvas = $derived(
    dimensionsValid && newWidth * newHeight > 3072 * 3072,
  );
  const canCreate = $derived(
    dimensionsValid && !creating && newName.trim().length > 0,
  );
  const recentId = $derived(items.length > 0 ? items[0].project.id : "");
  const busy = $derived(
    openingId !== null || creating || importing,
  );

  $effect(() => {
    alive = true;
    void refresh();

    return () => {
      alive = false;
      revokeThumbnails();
    };
  });

  $effect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;

      if (dialog !== "none") {
        closeDialog();
        return;
      }
      if (menuId !== null) {
        menuId = null;
        return;
      }
      if (openingId === null && !creating && !importing) onClose();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  async function refresh(): Promise<void> {
    loading = true;
    listError = "";

    try {
      const next = await listProjects();
      if (!alive) return;

      const built: GalleryItem[] = [];
      for (const project of next) {
        let thumbnailUrl: string | null = null;

        if (project.thumbnail) {
          const copy = new Uint8Array(project.thumbnail.byteLength);
          copy.set(project.thumbnail);
          thumbnailUrl = URL.createObjectURL(
            new Blob([copy], { type: "image/png" }),
          );
        }

        built.push({ project, thumbnailUrl });
      }

      revokeThumbnails();
      items = built;
    } catch (error) {
      if (alive) listError = messageOf(error);
    } finally {
      if (alive) loading = false;
    }
  }

  function revokeThumbnails(): void {
    for (const item of items) {
      if (item.thumbnailUrl) URL.revokeObjectURL(item.thumbnailUrl);
    }
  }

  async function openProject(item: ProjectSummary): Promise<void> {
    if (busy) return;

    menuId = null;
    openingId = item.id;

    try {
      await onOpenProject(item.id);
      openingId = null;
      onClose();
    } catch (error) {
      dialogMessage = messageOf(error);
      dialog = "error";
    } finally {
      openingId = null;
    }
  }

  function openNewDialog(): void {
    newName = "Untitled";
    presetId = "2048";
    customWidth = "2048";
    customHeight = "2048";
    dialog = "new";
  }

  async function createProject(): Promise<void> {
    if (!canCreate) return;

    creating = true;
    try {
      await onCreateProject(
        newName.trim(),
        newWidth,
        newHeight,
      );
      creating = false;
      onClose();
    } catch (error) {
      creating = false;
      dialogMessage = messageOf(error);
      dialog = "error";
    }
  }

  function openRenameDialog(item: ProjectSummary): void {
    menuId = null;
    renameTarget = item;
    renameName = item.name;
    dialog = "rename";
  }

  async function confirmRename(): Promise<void> {
    const target = renameTarget;
    const name = renameName.trim();
    if (!target || name.length === 0 || renameBusy) return;

    renameBusy = true;
    try {
      if (target.id === project.currentId) {
        const saved = await project.flush();
        if (!saved) {
          throw new Error(
            project.error || "Could not save the current project.",
          );
        }
      }

      await renameProject(target.id, name);
      if (target.id === project.currentId) project.setName(name);

      dialog = "none";
      renameTarget = null;
      await refresh();
    } catch (error) {
      dialogMessage = messageOf(error);
      dialog = "error";
    } finally {
      renameBusy = false;
    }
  }

  async function duplicateProjectCard(item: ProjectSummary): Promise<void> {
    menuId = null;
    if (openingId !== null) return;

    try {
      if (item.id === project.currentId) {
        const saved = await project.flush();
        if (!saved) {
          throw new Error(
            project.error || "Could not save the current project.",
          );
        }
      }

      await duplicateProject(item.id);
      await refresh();
    } catch (error) {
      dialogMessage = messageOf(error);
      dialog = "error";
    }
  }

  function openDeleteDialog(item: ProjectSummary): void {
    menuId = null;
    deleteTarget = item;
    dialog = "delete";
  }

  async function confirmDelete(): Promise<void> {
    const target = deleteTarget;
    if (!target || deleteBusy) return;

    const deletingCurrent = target.id === project.currentId;
    deleteBusy = true;

    try {
      if (deletingCurrent) {
        const saved = await project.flush();
        if (!saved) {
          throw new Error(
            project.error || "Could not save the current project.",
          );
        }
      }

      await deleteProject(target.id);
      if (deletingCurrent) onCurrentDeleted();

      dialog = "none";
      deleteTarget = null;
      await refresh();
    } catch (error) {
      dialogMessage = messageOf(error);
      dialog = "error";
    } finally {
      deleteBusy = false;
    }
  }

  function closeDialog(): void {
    if (renameBusy || deleteBusy || creating) return;
    dialog = "none";
    renameTarget = null;
    deleteTarget = null;
  }

  async function importProject(): Promise<void> {
    if (busy) return;

    importing = true;
    try {
      const imported = await onImportProject();
      if (imported) onClose();
    } catch (error) {
      dialogMessage = messageOf(error);
      dialog = "error";
    } finally {
      importing = false;
    }
  }

  function formatBytes(bytes: number): string {
    if (bytes < 1024 * 1024) {
      return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    }

    const megabytes = bytes / (1024 * 1024);
    return megabytes >= 100
      ? `${Math.round(megabytes)} MB`
      : `${megabytes.toFixed(1)} MB`;
  }

  function formatDate(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "Unknown date";

    return date.toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  }

  function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
</script>

<div class="gallery">
  <div class="gallery-inner">
    <header class="gallery-header">
      <div class="header-title">
        <Logo size={44} />
        <div>
          <h1>Projects</h1>
          <p class="subtitle">
            {#if loading}
              Loading…
            {:else}
              {items.length}
              {items.length === 1 ? "project" : "projects"}
            {/if}
          </p>
        </div>
      </div>
      <div class="header-actions">
        <button
          type="button"
          class="header-button"
          disabled={busy}
          onclick={() => void importProject()}
        >
          Import
        </button>
        <button
          type="button"
          class="header-button"
          disabled={busy}
          onclick={onClose}
        >
          Close
        </button>
      </div>
    </header>

    {#if listError}
      <div class="status error">
        {listError}
        <button type="button" class="link-button" onclick={() => void refresh()}>
          Retry
        </button>
      </div>
    {/if}

    <div class="grid">
      <button type="button" class="card new-card" onclick={openNewDialog}>
        <span class="new-plus" aria-hidden="true">+</span>
        <span>New</span>
      </button>

      {#each items as item, index (item.project.id)}
        <article
          class="card"
          class:recent={item.project.id === recentId}
          class:menu-open={menuId === item.project.id}
        >
          <button
            type="button"
            class="card-open"
            disabled={busy}
            onclick={() => void openProject(item.project)}
          >
            <div class="thumb">
              {#if item.thumbnailUrl}
                <img src={item.thumbnailUrl} alt="" />
              {:else}
                <span class="thumb-empty">No preview</span>
              {/if}
            </div>
            <div class="card-info">
              <span class="card-name" title={item.project.name}>
                {item.project.name}
              </span>
              <span class="card-date">
                {formatDate(item.project.modifiedAt)} · {item.project.width}×{item
                  .project.height}
              </span>
            </div>
          </button>

          {#if index === 0}
            <span class="recent-pill">Recent</span>
          {/if}

          <button
            type="button"
            class="menu-button"
            aria-label={`Actions for ${item.project.name}`}
            onclick={() => {
              menuId =
                menuId === item.project.id ? null : item.project.id;
            }}
          >
            ⋯
          </button>

          {#if menuId === item.project.id}
            <div class="card-menu">
              <button
                type="button"
                onclick={() => openRenameDialog(item.project)}
              >
                Rename
              </button>
              <button
                type="button"
                onclick={() => void duplicateProjectCard(item.project)}
              >
                Duplicate
              </button>
              <button
                type="button"
                class="danger"
                onclick={() => openDeleteDialog(item.project)}
              >
                Delete
              </button>
            </div>
          {/if}
        </article>
      {/each}
    </div>

    {#if !loading && items.length === 0}
      <p class="empty">No projects yet. Start a new canvas.</p>
    {/if}

    {#if menuId !== null}
      <button
        type="button"
        class="menu-scrim"
        aria-label="Close menu"
        onclick={() => {
          menuId = null;
        }}
      ></button>
    {/if}
  </div>
</div>

{#if dialog !== "none"}
  <div
    class="dialog-scrim"
    role="presentation"
    onclick={(event) => {
      if (event.target === event.currentTarget) closeDialog();
    }}
  >
    <div class="dialog" role="dialog" aria-modal="true">
      {#if dialog === "new"}
        <h2>New project</h2>

        <label class="field">
          Name
          <input bind:value={newName} maxlength="80" />
        </label>

        <fieldset class="size-fieldset">
          <legend>Canvas size</legend>
          <div class="presets">
            {#each PRESETS as preset (preset.id)}
              <button
                type="button"
                class:active={presetId === preset.id}
                onclick={() => {
                  presetId = preset.id;
                }}
              >
                {preset.label}
              </button>
            {/each}
            <button
              type="button"
              class:active={presetId === "custom"}
              onclick={() => {
                presetId = "custom";
              }}
            >
              Custom
            </button>
          </div>
        </fieldset>

        {#if presetId === "custom"}
          <div class="size-inputs">
            <label class="field">
              Width
              <input
                type="text"
                inputmode="numeric"
                bind:value={customWidth}
              />
            </label>
            <span class="times">×</span>
            <label class="field">
              Height
              <input
                type="text"
                inputmode="numeric"
                bind:value={customHeight}
              />
            </label>
          </div>
        {/if}

        {#if !dimensionsValid}
          <p class="warning">
            Width and height must be whole numbers from 64 to 4096.
          </p>
        {:else}
          <p class="estimate">
            About {memoryLabel} per layer ({newWidth} × {newHeight})
          </p>
        {/if}

        {#if largeCanvas}
          <p class="warning">
            Large canvas: every layer uses about {memoryLabel}. Drawing and
            saving may be slower.
          </p>
        {/if}

        <div class="dialog-actions">
          <button type="button" onclick={closeDialog}>Cancel</button>
          <button
            type="button"
            class="primary"
            disabled={!canCreate}
            onclick={() => void createProject()}
          >
            {creating ? "Creating…" : "Create"}
          </button>
        </div>
      {:else if dialog === "rename"}
        <h2>Rename project</h2>
        <label class="field">
          Name
          <input bind:value={renameName} maxlength="80" />
        </label>
        <div class="dialog-actions">
          <button type="button" onclick={closeDialog}>Cancel</button>
          <button
            type="button"
            class="primary"
            disabled={renameBusy || renameName.trim().length === 0}
            onclick={() => void confirmRename()}
          >
            {renameBusy ? "Renaming…" : "Rename"}
          </button>
        </div>
      {:else if dialog === "delete"}
        <h2>Delete project?</h2>
        <p class="dialog-text">
          “{deleteTarget?.name}” will be deleted permanently.
        </p>
        <div class="dialog-actions">
          <button type="button" onclick={closeDialog}>Cancel</button>
          <button
            type="button"
            class="danger-button"
            disabled={deleteBusy}
            onclick={() => void confirmDelete()}
          >
            {deleteBusy ? "Deleting…" : "Delete"}
          </button>
        </div>
      {:else if dialog === "error"}
        <h2>Project error</h2>
        <p class="error-text">{dialogMessage}</p>
        <div class="dialog-actions">
          <button type="button" class="primary" onclick={closeDialog}>
            Close
          </button>
        </div>
      {/if}
    </div>
  </div>
{/if}

{#if busy}
  <div class="loading-overlay" role="status">
    <div class="spinner"></div>
    <span>
      {creating
        ? "Creating project…"
        : importing
          ? "Importing project…"
          : "Opening project…"}
    </span>
  </div>
{/if}

<style>
  .gallery {
    position: fixed;
    inset: 0;
    z-index: 20;
    box-sizing: border-box;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 24px 24px 64px;
    background-color: #1b1b1b;
    color: #e9e9e9;
    pointer-events: auto;
    touch-action: pan-y;
  }

  .gallery-inner {
    max-width: 1500px;
    margin: 0 auto;
  }

  .gallery-header {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 16px;
    margin-bottom: 22px;
  }

  .header-title {
    display: flex;
    align-items: center;
    gap: 14px;
  }

  .gallery-header h1 {
    margin: 0;
    font-size: 24px;
    font-weight: 650;
    letter-spacing: 0.02em;
  }

  .subtitle {
    margin: 4px 0 0;
    font-size: 13px;
    color: rgba(255, 255, 255, 0.45);
  }

  .header-actions {
    display: flex;
    gap: 8px;
  }

  .header-button {
    padding: 9px 16px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 9px;
    background: transparent;
    color: rgba(255, 255, 255, 0.8);
    font-size: 13px;
    cursor: pointer;
    touch-action: manipulation;
  }

  .header-button:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .header-button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .status {
    margin: 0 0 16px;
    font-size: 13px;
    color: rgba(255, 255, 255, 0.55);
  }

  .status.error {
    color: #ffb4ae;
  }

  .link-button {
    margin-left: 8px;
    padding: 0;
    border: 0;
    background: transparent;
    color: #8fb6ff;
    font-size: 13px;
    text-decoration: underline;
    cursor: pointer;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
    gap: 16px;
  }

  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    min-width: 0;
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 14px;
    background-color: #262626;
  }

  .card.recent {
    border-color: rgba(255, 205, 120, 0.7);
    box-shadow:
      0 0 0 1px rgba(255, 205, 120, 0.28),
      0 0 24px rgba(255, 205, 120, 0.08);
  }

  .card.menu-open {
    z-index: 7;
  }

  .card-open {
    display: block;
    width: 100%;
    min-width: 0;
    padding: 0;
    border: 0;
    border-radius: 13px;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    touch-action: manipulation;
  }

  .card-open:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .thumb {
    position: relative;
    aspect-ratio: 1;
    overflow: hidden;
    border-radius: 13px 13px 0 0;
    background-color: #d4d4d4;
    background-image:
      linear-gradient(45deg, #bfbfbf 25%, transparent 25%, transparent 75%, #bfbfbf 75%),
      linear-gradient(45deg, #bfbfbf 25%, transparent 25%, transparent 75%, #bfbfbf 75%);
    background-size: 18px 18px;
    background-position:
      0 0,
      9px 9px;
  }

  .thumb img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .thumb-empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: rgba(0, 0, 0, 0.42);
    font-size: 12px;
  }

  .card-info {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 10px 12px 12px;
  }

  .card-name {
    overflow: hidden;
    color: #f0f0f0;
    font-size: 14px;
    font-weight: 600;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .card-date {
    overflow: hidden;
    color: rgba(255, 255, 255, 0.42);
    font-size: 11px;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .recent-pill {
    position: absolute;
    top: 8px;
    left: 8px;
    padding: 2px 7px;
    border: 1px solid rgba(255, 205, 120, 0.5);
    border-radius: 999px;
    background-color: rgba(20, 20, 20, 0.74);
    color: #ffd078;
    font-size: 10px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    pointer-events: none;
  }

  .menu-button {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background-color: rgba(18, 18, 18, 0.7);
    color: #ffffff;
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
    touch-action: manipulation;
  }

  .menu-button:hover {
    background-color: rgba(18, 18, 18, 0.92);
  }

  .card-menu {
    position: absolute;
    top: 40px;
    right: 6px;
    z-index: 8;
    display: flex;
    flex-direction: column;
    min-width: 140px;
    padding: 6px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 10px;
    background-color: #242424;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
  }

  .card-menu button {
    padding: 9px 10px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: #eeeeee;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
    touch-action: manipulation;
  }

  .card-menu button:hover {
    background-color: rgba(255, 255, 255, 0.09);
  }

  .card-menu .danger {
    color: #ff8a80;
  }

  .menu-scrim {
    position: fixed;
    inset: 0;
    z-index: 6;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: default;
  }

  .new-card {
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: 180px;
    border-style: dashed;
    border-color: rgba(255, 255, 255, 0.25);
    background-color: rgba(255, 255, 255, 0.02);
    color: rgba(255, 255, 255, 0.65);
    font-size: 14px;
    cursor: pointer;
    touch-action: manipulation;
  }

  .new-card:hover {
    border-color: rgba(255, 255, 255, 0.45);
    background-color: rgba(255, 255, 255, 0.05);
  }

  .new-plus {
    font-size: 34px;
    font-weight: 300;
    line-height: 1;
  }

  .empty {
    margin: 26px 0 0;
    color: rgba(255, 255, 255, 0.4);
    font-size: 13px;
  }

  .dialog-scrim {
    position: fixed;
    inset: 0;
    z-index: 30;
    display: grid;
    place-items: center;
    box-sizing: border-box;
    padding: 24px;
    background-color: rgba(0, 0, 0, 0.62);
    pointer-events: auto;
  }

  .dialog {
    box-sizing: border-box;
    width: min(420px, 100%);
    max-height: 86vh;
    overflow-y: auto;
    padding: 20px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 16px;
    background-color: #212121;
    color: #eeeeee;
    box-shadow: 0 24px 70px rgba(0, 0, 0, 0.6);
    touch-action: pan-y;
  }

  .dialog h2 {
    margin: 0 0 16px;
    font-size: 18px;
    font-weight: 650;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12px;
    color: rgba(255, 255, 255, 0.6);
  }

  .field input {
    box-sizing: border-box;
    width: 100%;
    padding: 10px 12px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 8px;
    outline: none;
    background-color: #171717;
    color: #ffffff;
    font-size: 14px;
    user-select: text;
  }

  .field input:focus {
    border-color: rgba(120, 170, 255, 0.7);
  }

  .size-fieldset {
    margin: 18px 0 0;
    padding: 0;
    border: 0;
  }

  .size-fieldset legend {
    padding: 0;
    color: rgba(255, 255, 255, 0.6);
    font-size: 12px;
  }

  .presets {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    margin-top: 8px;
  }

  .presets button {
    padding: 10px 8px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 9px;
    background: transparent;
    color: #dddddd;
    font-size: 12px;
    cursor: pointer;
    touch-action: manipulation;
  }

  .presets button.active {
    border-color: #79a9ff;
    background-color: rgba(90, 130, 220, 0.18);
    color: #ffffff;
  }

  .size-inputs {
    display: flex;
    align-items: flex-end;
    gap: 10px;
    margin-top: 12px;
  }

  .size-inputs .field {
    flex: 1;
  }

  .times {
    padding-bottom: 10px;
    color: rgba(255, 255, 255, 0.45);
    font-size: 13px;
  }

  .estimate {
    margin: 12px 0 0;
    color: rgba(255, 255, 255, 0.55);
    font-size: 12px;
  }

  .warning {
    margin: 12px 0 0;
    color: #ffcf70;
    font-size: 12px;
    line-height: 1.4;
  }

  .dialog-text {
    margin: 0;
    color: rgba(255, 255, 255, 0.7);
    font-size: 13px;
    line-height: 1.5;
  }

  .error-text {
    margin: 0;
    color: #ffb4ae;
    font-size: 13px;
    line-height: 1.5;
    white-space: pre-wrap;
  }

  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 20px;
  }

  .dialog-actions button {
    padding: 9px 16px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 9px;
    background: transparent;
    color: #dddddd;
    font-size: 13px;
    cursor: pointer;
    touch-action: manipulation;
  }

  .dialog-actions button.primary {
    border-color: #79a9ff;
    background-color: #4a7cd8;
    color: #ffffff;
  }

  .dialog-actions button.danger-button {
    border-color: rgba(255, 120, 110, 0.5);
    background-color: rgba(200, 60, 50, 0.85);
    color: #ffffff;
  }

  .dialog-actions button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .loading-overlay {
    position: fixed;
    inset: 0;
    z-index: 40;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    background-color: rgba(14, 14, 14, 0.72);
    color: #eeeeee;
    font-size: 14px;
    pointer-events: auto;
  }

  .spinner {
    width: 34px;
    height: 34px;
    border: 3px solid rgba(255, 255, 255, 0.18);
    border-top-color: #8fb6ff;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
