<script lang="ts">
  import type { BlendMode } from "$lib/engine/layer";
  import { collab } from "$lib/state/collab.svelte";
  import { importChoice } from "$lib/state/importChoice.svelte";
  import { layers, type LayerInfo } from "$lib/state/layers.svelte";
  import { tools } from "$lib/state/tools.svelte";

  interface Props {
    onNotice: (message: string) => void;
    onImportImages: (files: File[]) => void;
  }

  let { onNotice, onImportImages }: Props = $props();

  const BLEND_LABELS: Record<BlendMode, string> = {
    normal: "Normal",
    multiply: "Multiply",
    screen: "Screen",
    overlay: "Overlay",
    darken: "Darken",
    lighten: "Lighten",
    "color-dodge": "Color Dodge",
    "color-burn": "Color Burn",
    "soft-light": "Soft Light",
    "hard-light": "Hard Light",
    difference: "Difference",
  };

  const blendOptions = Object.entries(BLEND_LABELS) as Array<
    [BlendMode, string]
  >;

  const displayLayers = $derived([...layers.layers].reverse());
  const lockByLayer = $derived(
    new Map(collab.locks.map((lock) => [lock.layerId, lock])),
  );
  const activeLayer = $derived(layers.activeLayer);
  const opacityPercent = $derived(
    Math.round((activeLayer?.opacity ?? 1) * 100),
  );

  let panelElement = $state<HTMLElement | null>(null);
  let contentElement = $state<HTMLElement | null>(null);

  const thumbnailNodes = new Map<string, HTMLCanvasElement>();

  let menuLayerId = $state<string | null>(null);
  let menuTop = $state(0);
  let headerMenuOpen = $state(false);
  let fileInput = $state<HTMLInputElement | null>(null);

  let renamingId = $state<string | null>(null);
  let renameValue = $state("");
  let renameInput = $state<HTMLInputElement | null>(null);

  let draggingId = $state<string | null>(null);
  let insertionIndex = $state<number | null>(null);
  let insertionY = $state(0);

  interface DragRow {
    middle: number;
    top: number;
    bottom: number;
  }

  let dragRows: DragRow[] = [];
  let dragContent: HTMLElement | null = null;
  let dragPointerId: number | null = null;

  const menuLayer = $derived(
    menuLayerId === null
      ? undefined
      : layers.layers.find((layer) => layer.id === menuLayerId),
  );

  const menuOnBottom = $derived(
    menuLayerId !== null &&
      displayLayers.length > 0 &&
      displayLayers[displayLayers.length - 1].id === menuLayerId,
  );

  $effect(() => {
    if (renamingId === null) return;
    renameInput?.focus();
    renameInput?.select();
  });

  $effect(() => {
    layers.thumbnailRevision;
    for (const [id, node] of thumbnailNodes) {
      paintThumbnail(node, id);
    }
  });

  $effect(() => {
    layers.setThumbnailsWanted(true);
    return () => layers.setThumbnailsWanted(false);
  });

  function paintThumbnail(node: HTMLCanvasElement, layerId: string): void {
    const source = layers.getThumbnail(layerId);
    if (!source) return;

    if (node.width !== source.width) node.width = source.width;
    if (node.height !== source.height) node.height = source.height;

    const context = node.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, node.width, node.height);
    context.drawImage(source, 0, 0);
  }

  function thumbnailAction(node: HTMLCanvasElement, layerId: string) {
    let currentId = layerId;
    thumbnailNodes.set(currentId, node);
    paintThumbnail(node, currentId);

    return {
      update(nextId: string) {
        thumbnailNodes.delete(currentId);
        currentId = nextId;
        thumbnailNodes.set(currentId, node);
        paintThumbnail(node, currentId);
      },
      destroy() {
        thumbnailNodes.delete(currentId);
      },
    };
  }

  function addLayer(): void {
    if (!layers.addLayer()) {
      onNotice("Layer limit reached (20)");
    }
  }

  /** Opens the picker synchronously so the browser keeps the user gesture. */
  function openImportPicker(): void {
    if (!layers.canAddLayer) return;
    fileInput?.click();
  }

  function handleImportInput(event: Event): void {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) return;

    const files = input.files ? Array.from(input.files) : [];
    // Reset first so choosing the same file again still fires `change`.
    input.value = "";

    if (files.length > 0) onImportImages(files);
  }

  function toggleHeaderMenu(): void {
    menuLayerId = null;
    headerMenuOpen = !headerMenuOpen;
  }

  function resetImportChoice(): void {
    importChoice.reset();
    headerMenuOpen = false;
    onNotice("Import chooser restored");
  }

  function selectLayer(id: string): void {
    if (draggingId !== null) return;
    layers.setActive(id);
  }

  function toggleVisible(event: MouseEvent, layer: LayerInfo): void {
    event.stopPropagation();
    layers.updateLayer(layer.id, { visible: !layer.visible });
  }

  function openMenu(event: MouseEvent, id: string): void {
    event.stopPropagation();
    headerMenuOpen = false;

    const button = event.currentTarget;
    const panel = panelElement;
    if (!(button instanceof HTMLElement) || !panel) return;

    const row = button.closest("[data-layer-id]");
    if (!(row instanceof HTMLElement)) return;

    const rowRect = row.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const menuHeight = 10 * 34 + 20;

    let top = rowRect.bottom - panelRect.top + 6;
    if (top + menuHeight > panelRect.height) {
      top = Math.max(6, rowRect.top - panelRect.top - menuHeight - 6);
    }

    menuTop = top;
    menuLayerId = id;
  }

  function closeMenu(): void {
    menuLayerId = null;
  }

  function beginRename(layer: LayerInfo): void {
    closeMenu();
    renameValue = layer.name;
    renamingId = layer.id;
  }

  function commitRename(): void {
    const id = renamingId;
    if (id === null) return;
    renamingId = null;

    const name = renameValue.trim();
    if (name.length === 0) return;

    const layer = layers.layers.find((info) => info.id === id);
    if (layer && layer.name !== name) {
      layers.updateLayer(id, { name });
    }
  }

  function cancelRename(): void {
    renamingId = null;
  }

  function renameKey(event: KeyboardEvent): void {
    if (event.key === "Enter") {
      event.preventDefault();
      commitRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelRename();
    }
  }

  function duplicateLayer(layer: LayerInfo): void {
    closeMenu();
    if (!layers.duplicateLayer(layer.id)) {
      onNotice("Layer limit reached (20)");
    }
  }

  function clearLayer(layer: LayerInfo): void {
    closeMenu();
    if (!layers.clearLayer(layer.id)) {
      onNotice("This layer can't be cleared");
    }
  }

  function flipLayer(layer: LayerInfo, axis: "h" | "v"): void {
    closeMenu();
    if (layer.locked) {
      onNotice("Layer is locked");
      return;
    }
    layers.flipLayer(layer.id, axis);
  }

  function mergeDown(layer: LayerInfo): void {
    closeMenu();
    if (!layers.mergeDown(layer.id)) {
      onNotice("Can't merge this layer down");
    }
  }

  function deleteLayer(layer: LayerInfo): void {
    closeMenu();
    if (!layers.removeLayer(layer.id)) {
      onNotice("Keep at least one layer");
    }
  }

  function toggleLock(layer: LayerInfo): void {
    closeMenu();
    layers.updateLayer(layer.id, { locked: !layer.locked });
  }

  function toggleAlphaLock(layer: LayerInfo): void {
    closeMenu();
    layers.updateLayer(layer.id, { alphaLock: !layer.alphaLock });
  }

  function toggleClipped(layer: LayerInfo): void {
    closeMenu();
    layers.updateLayer(layer.id, { clipped: !layer.clipped });
  }

  function beginOpacity(): void {
    const layer = layers.activeLayer;
    if (layer) layers.beginOpacityPreview(layer.id);
  }

  function inputOpacity(event: Event): void {
    const layer = layers.activeLayer;
    const input = event.currentTarget;
    if (!layer || !(input instanceof HTMLInputElement)) return;
    layers.previewOpacity(layer.id, Number(input.value) / 100);
  }

  function commitOpacity(event: Event): void {
    const layer = layers.activeLayer;
    const input = event.currentTarget;
    if (!layer || !(input instanceof HTMLInputElement)) return;
    layers.commitOpacity(layer.id, Number(input.value) / 100);
  }

  function changeBlend(event: Event): void {
    const layer = layers.activeLayer;
    const select = event.currentTarget;
    if (!layer || !(select instanceof HTMLSelectElement)) return;
    layers.updateLayer(layer.id, {
      blend: select.value as BlendMode,
    });
  }

  function startDrag(event: PointerEvent, id: string): void {
    if (event.pointerType === "mouse" && event.button !== 0) return;

    const handle = event.currentTarget;
    const content = contentElement;
    if (!(handle instanceof HTMLElement) || !content) return;

    event.preventDefault();
    event.stopPropagation();

    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // The pointer may already be gone before capture is established.
    }

    dragPointerId = event.pointerId;
    dragContent = content;
    dragRows = [];

    const rows = content.querySelectorAll<HTMLElement>("[data-layer-id]");
    rows.forEach((row) => {
      const rowId = row.dataset.layerId;
      if (!rowId || rowId === id) return;
      const rect = row.getBoundingClientRect();
      dragRows.push({
        middle: (rect.top + rect.bottom) / 2,
        top: rect.top,
        bottom: rect.bottom,
      });
    });

    draggingId = id;
    updateDrop(event.clientY);
  }

  function moveDrag(event: PointerEvent): void {
    if (draggingId === null || event.pointerId !== dragPointerId) return;
    event.preventDefault();
    updateDrop(event.clientY);
  }

  function updateDrop(clientY: number): void {
    const content = dragContent;
    if (draggingId === null || !content) return;

    let gap = 0;
    for (const row of dragRows) {
      if (row.middle < clientY) gap++;
    }
    insertionIndex = gap;

    const contentRect = content.getBoundingClientRect();
    let lineClientY: number;
    if (gap < dragRows.length) {
      lineClientY = dragRows[gap].top;
    } else if (dragRows.length > 0) {
      lineClientY = dragRows[dragRows.length - 1].bottom;
    } else {
      lineClientY = contentRect.top;
    }
    insertionY = lineClientY - contentRect.top;
  }

  function endDrag(event: PointerEvent): void {
    if (draggingId === null || event.pointerId !== dragPointerId) return;
    event.preventDefault();

    const id = draggingId;
    const gap = insertionIndex;
    const count = displayLayers.length;

    releaseDragPointer(event.currentTarget);
    resetDrag();

    if (gap === null) return;
    layers.moveLayer(id, count - 1 - gap);
  }

  function cancelDrag(event: PointerEvent): void {
    if (draggingId === null) return;
    releaseDragPointer(event.currentTarget);
    resetDrag();
  }

  function releaseDragPointer(target: EventTarget | null): void {
    if (dragPointerId === null || !(target instanceof HTMLElement)) return;
    try {
      if (target.hasPointerCapture(dragPointerId)) {
        target.releasePointerCapture(dragPointerId);
      }
    } catch {
      // The pointer may already be inactive.
    }
  }

  function resetDrag(): void {
    draggingId = null;
    insertionIndex = null;
    dragRows = [];
    dragContent = null;
    dragPointerId = null;
  }
</script>

<div class="layers-panel" bind:this={panelElement} role="dialog" aria-label="Layers">
  <div class="panel-header">
    <span class="title">Layers</span>
    <span class="layer-count">{layers.layers.length}/{layers.maxLayers}</span>
    <button
      type="button"
      class="import-button"
      aria-label="Import image"
      title={layers.canAddLayer ? "Import image" : "Layer limit reached"}
      disabled={!layers.canAddLayer}
      onclick={openImportPicker}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 4v10"></path>
        <path d="M8 10l4 4 4-4"></path>
        <path d="M5 19h14"></path>
      </svg>
      <span>Import</span>
    </button>
    <button
      type="button"
      class="add-button"
      aria-label="Add layer"
      title={layers.canAddLayer ? "Add layer" : "Layer limit reached"}
      disabled={!layers.canAddLayer}
      onclick={addLayer}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 5v14"></path>
        <path d="M5 12h14"></path>
      </svg>
    </button>
    <button
      type="button"
      class="add-button header-menu-button"
      aria-label="Layers options"
      aria-expanded={headerMenuOpen}
      title="Layers options"
      onclick={toggleHeaderMenu}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="5" r="1.4"></circle>
        <circle cx="12" cy="12" r="1.4"></circle>
        <circle cx="12" cy="19" r="1.4"></circle>
      </svg>
    </button>
    <input
      class="file-input"
      type="file"
      accept="image/png,image/jpeg,image/webp"
      multiple
      bind:this={fileInput}
      onchange={handleImportInput}
      aria-hidden="true"
      tabindex="-1"
    />
  </div>

  {#if headerMenuOpen}
    <div
      class="menu-scrim"
      onclick={() => (headerMenuOpen = false)}
      aria-hidden="true"
    ></div>
    <div class="header-menu" role="menu">
      <button
        type="button"
        class="menu-item toggle-item"
        role="menuitemcheckbox"
        aria-checked={tools.adjustAfterImport}
        onclick={() => tools.setAdjustAfterImport(!tools.adjustAfterImport)}
      >
        <span>Adjust after import</span>
        <span class="check">{tools.adjustAfterImport ? "✓" : ""}</span>
      </button>
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        disabled={importChoice.remembered === null}
        title={importChoice.remembered === null
          ? "Imports already ask where to go"
          : `Remembered: ${importChoice.remembered === "layer" ? "As layer(s)" : "As reference"}`}
        onclick={resetImportChoice}
      >
        Reset import choice
      </button>
    </div>
  {/if}

  {#if activeLayer}
    <div class="controls">
      <div class="control-row">
        <span class="control-label">Opacity</span>
        <span class="control-value">{opacityPercent}%</span>
      </div>
      <input
        class="opacity-slider"
        type="range"
        min="0"
        max="100"
        step="1"
        value={opacityPercent}
        aria-label="Layer opacity"
        onpointerdown={beginOpacity}
        oninput={inputOpacity}
        onchange={commitOpacity}
      />
      <div class="control-row blend-row">
        <span class="control-label">Blend</span>
        <select
          class="blend-select"
          value={activeLayer.blend}
          aria-label="Layer blend mode"
          onchange={changeBlend}
        >
          {#each blendOptions as [value, label] (value)}
            <option {value}>{label}</option>
          {/each}
        </select>
      </div>
    </div>
  {/if}

  <div class="layer-list">
    <div class="list-content" bind:this={contentElement}>
      {#each displayLayers as layer (layer.id)}
        {@const remoteLock = lockByLayer.get(layer.id)}
        <div
          class="layer-row"
          class:active={layer.id === layers.activeLayerId}
          class:dragging={layer.id === draggingId}
          data-layer-id={layer.id}
          role="button"
          tabindex="0"
          aria-pressed={layer.id === layers.activeLayerId}
          onclick={() => selectLayer(layer.id)}
          onkeydown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              selectLayer(layer.id);
            }
          }}
        >
          <span class="thumbnail-box">
            <canvas
              class="thumbnail"
              use:thumbnailAction={layer.id}
              aria-hidden="true"
            ></canvas>
          </span>

          <span class="layer-info">
            {#if renamingId === layer.id}
              <input
                class="rename-input"
                bind:this={renameInput}
                bind:value={renameValue}
                aria-label="Layer name"
                onkeydown={renameKey}
                onblur={commitRename}
                onclick={(event) => event.stopPropagation()}
              />
            {:else}
              <span class="layer-name">{layer.name}</span>
            {/if}

            <span class="badges">
              {#if remoteLock}
                <span
                  class="badge remote-lock"
                  class:mine={remoteLock.connectionId === collab.connectionId}
                  title={remoteLock.connectionId === collab.connectionId
                    ? "You are editing this layer"
                    : `${remoteLock.userName} is editing this layer`}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="5" y="11" width="14" height="9" rx="2"></rect>
                    <path d="M8 11V8a4 4 0 0 1 8 0v3"></path>
                  </svg>
                  <span class="remote-lock-name">
                    {remoteLock.connectionId === collab.connectionId
                      ? "You"
                      : remoteLock.userName}
                  </span>
                </span>
              {/if}
              {#if layer.locked}
                <span class="badge" title="Locked">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="5" y="11" width="14" height="9" rx="2"></rect>
                    <path d="M8 11V8a4 4 0 0 1 8 0v3"></path>
                  </svg>
                </span>
              {/if}
              {#if layer.alphaLock}
                <span class="badge alpha" title="Alpha lock">α</span>
              {/if}
              {#if layer.clipped}
                <span class="badge" title="Clipped to layer below">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M7 5h10"></path>
                    <path d="M12 8v8"></path>
                    <path d="M9 13l3 3 3-3"></path>
                  </svg>
                </span>
              {/if}
            </span>
          </span>

          <button
            type="button"
            class="row-button"
            aria-label={layer.visible ? "Hide layer" : "Show layer"}
            title={layer.visible ? "Hide layer" : "Show layer"}
            onclick={(event) => toggleVisible(event, layer)}
          >
            {#if layer.visible}
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"></path>
                <circle cx="12" cy="12" r="2.5"></circle>
              </svg>
            {:else}
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"></path>
                <path d="M4 4l16 16"></path>
              </svg>
            {/if}
          </button>

          <button
            type="button"
            class="row-button"
            aria-label="Layer actions"
            title="Layer actions"
            onclick={(event) => openMenu(event, layer.id)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="6" cy="12" r="1.4"></circle>
              <circle cx="12" cy="12" r="1.4"></circle>
              <circle cx="18" cy="12" r="1.4"></circle>
            </svg>
          </button>

          <button
            type="button"
            class="drag-handle"
            tabindex="-1"
            aria-label="Reorder layer"
            title="Drag to reorder"
            onpointerdown={(event) => startDrag(event, layer.id)}
            onpointermove={moveDrag}
            onpointerup={endDrag}
            onpointercancel={cancelDrag}
            onlostpointercapture={() => {
              if (draggingId !== null) resetDrag();
            }}
            onclick={(event) => event.stopPropagation()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 8h14"></path>
              <path d="M5 12h14"></path>
              <path d="M5 16h14"></path>
            </svg>
          </button>
        </div>
      {/each}

      {#if insertionIndex !== null}
        <div
          class="insertion-line"
          style={`top:${insertionY}px`}
          aria-hidden="true"
        ></div>
      {/if}
    </div>
  </div>

  {#if menuLayer}
    <div class="menu-scrim" onclick={closeMenu} aria-hidden="true"></div>

    <div class="layer-menu" style={`top:${menuTop}px`} role="menu">
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        onclick={() => beginRename(menuLayer)}
      >
        Rename
      </button>
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        disabled={!layers.canAddLayer}
        onclick={() => duplicateLayer(menuLayer)}
      >
        Duplicate
      </button>
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        onclick={() => clearLayer(menuLayer)}
      >
        Clear
      </button>
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        onclick={() => flipLayer(menuLayer, "h")}
      >
        Flip Horizontal
      </button>
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        onclick={() => flipLayer(menuLayer, "v")}
      >
        Flip Vertical
      </button>
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        disabled={menuOnBottom}
        onclick={() => mergeDown(menuLayer)}
      >
        Merge Down
      </button>
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        disabled={displayLayers.length <= 1}
        onclick={() => deleteLayer(menuLayer)}
      >
        Delete
      </button>
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        onclick={() => toggleLock(menuLayer)}
      >
        {menuLayer.locked ? "Unlock" : "Lock"}
      </button>
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        onclick={() => toggleAlphaLock(menuLayer)}
      >
        {menuLayer.alphaLock ? "Unlock Alpha" : "Alpha Lock"}
      </button>
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        disabled={menuOnBottom}
        onclick={() => toggleClipped(menuLayer)}
      >
        {menuLayer.clipped ? "Unclip" : "Clip to Layer Below"}
      </button>
    </div>
  {/if}
</div>

<style>
  .layers-panel {
    position: absolute;
    top: calc(100% + 8px);
    right: 10px;
    z-index: 4;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    width: 300px;
    max-height: 70vh;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 14px;
    background-color: rgba(24, 24, 24, 0.98);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
    pointer-events: auto;
  }

  .panel-header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 8px 4px 14px;
  }

  .title {
    flex: 1;
    color: #e8e8e8;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.04em;
  }

  .layer-count {
    color: rgba(255, 255, 255, 0.5);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  .add-button {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    outline: none;
    background: transparent;
    color: rgba(255, 255, 255, 0.8);
    cursor: pointer;
    touch-action: manipulation;
  }

  .add-button:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .add-button:focus-visible {
    background-color: rgba(255, 255, 255, 0.12);
  }

  .add-button:disabled {
    opacity: 0.35;
    cursor: default;
    background: transparent;
  }

  .add-button svg {
    width: 20px;
    height: 20px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
  }

  .header-menu-button svg {
    width: 18px;
    height: 18px;
    fill: currentColor;
    stroke: none;
  }

  .import-button {
    display: flex;
    align-items: center;
    gap: 5px;
    min-height: 44px;
    padding: 0 10px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 9px;
    outline: none;
    background: transparent;
    color: rgba(255, 255, 255, 0.82);
    font-size: 12px;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
  }

  .import-button:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .import-button:focus-visible {
    background-color: rgba(255, 255, 255, 0.12);
  }

  .import-button:disabled {
    opacity: 0.35;
    cursor: default;
    background: transparent;
  }

  .import-button svg {
    width: 17px;
    height: 17px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .file-input {
    display: none;
  }

  .controls {
    padding: 2px 14px 10px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }

  .control-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .blend-row {
    margin-top: 6px;
  }

  .control-label {
    color: rgba(255, 255, 255, 0.6);
    font-size: 12px;
  }

  .control-value {
    color: rgba(255, 255, 255, 0.85);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  .opacity-slider {
    display: block;
    width: 100%;
    height: 24px;
    margin: 0;
    accent-color: #7aa2ff;
    touch-action: none;
  }

  .blend-select {
    flex: 1;
    max-width: 170px;
    height: 28px;
    padding: 0 6px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 7px;
    background-color: rgba(255, 255, 255, 0.08);
    color: #e8e8e8;
    font-size: 12px;
    outline: none;
  }

  .layer-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .list-content {
    position: relative;
    padding: 6px 8px 8px;
  }

  .layer-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 8px;
    box-sizing: border-box;
    min-height: 60px;
    padding: 6px;
    border-radius: 10px;
    color: #e8e8e8;
    cursor: pointer;
    touch-action: manipulation;
  }

  .layer-row:hover {
    background-color: rgba(255, 255, 255, 0.06);
  }

  .layer-row.active {
    background-color: rgba(255, 255, 255, 0.13);
  }

  .layer-row:focus-visible {
    outline: 1px solid rgba(255, 255, 255, 0.35);
  }

  .layer-row.dragging {
    opacity: 0.4;
  }

  .thumbnail-box {
    position: relative;
    flex: none;
    width: 48px;
    height: 48px;
    overflow: hidden;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 6px;
    background-color: #ffffff;
    background-image:
      linear-gradient(45deg, #cfcfcf 25%, transparent 25%),
      linear-gradient(-45deg, #cfcfcf 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #cfcfcf 75%),
      linear-gradient(-45deg, transparent 75%, #cfcfcf 75%);
    background-size: 12px 12px;
    background-position:
      0 0,
      0 6px,
      6px -6px,
      -6px 0;
  }

  .thumbnail {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .layer-info {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }

  .layer-name {
    overflow: hidden;
    color: #e8e8e8;
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rename-input {
    width: 100%;
    min-width: 0;
    height: 26px;
    padding: 0 6px;
    border: 1px solid rgba(122, 162, 255, 0.7);
    border-radius: 6px;
    outline: none;
    background-color: rgba(0, 0, 0, 0.35);
    color: #ffffff;
    font-size: 13px;
    user-select: text;
  }

  .badges {
    display: flex;
    gap: 4px;
    min-height: 12px;
  }

  .badge {
    display: grid;
    place-items: center;
    width: 14px;
    height: 14px;
    color: rgba(255, 255, 255, 0.55);
  }

  .badge svg {
    width: 12px;
    height: 12px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .badge.alpha {
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
  }

  .badge.remote-lock {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    width: auto;
    max-width: 96px;
    padding: 1px 5px;
    border: 1px solid rgba(255, 205, 120, 0.32);
    border-radius: 999px;
    color: rgba(255, 205, 120, 0.9);
    font-size: 9px;
    letter-spacing: 0.02em;
    line-height: 1.25;
  }

  .badge.remote-lock.mine {
    border-color: rgba(143, 182, 255, 0.32);
    color: rgba(143, 182, 255, 0.9);
  }

  .remote-lock-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .row-button {
    display: grid;
    place-items: center;
    flex: none;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 7px;
    outline: none;
    background: transparent;
    color: rgba(255, 255, 255, 0.7);
    cursor: pointer;
    touch-action: manipulation;
  }

  .row-button:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .row-button:focus-visible {
    background-color: rgba(255, 255, 255, 0.12);
  }

  .row-button svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .drag-handle {
    display: grid;
    place-items: center;
    flex: none;
    width: 26px;
    height: 44px;
    padding: 0;
    border: 0;
    outline: none;
    background: transparent;
    color: rgba(255, 255, 255, 0.45);
    cursor: grab;
    touch-action: none;
  }

  .drag-handle:active {
    cursor: grabbing;
  }

  .drag-handle svg {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
  }

  .insertion-line {
    position: absolute;
    left: 6px;
    right: 6px;
    height: 2px;
    margin-top: -1px;
    border-radius: 1px;
    background-color: #7aa2ff;
    pointer-events: none;
  }

  .menu-scrim {
    position: absolute;
    inset: 0;
    z-index: 5;
    border-radius: 14px;
  }

  .header-menu {
    position: absolute;
    top: 48px;
    right: 8px;
    z-index: 6;
    box-sizing: border-box;
    width: 210px;
    padding: 6px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 12px;
    background-color: rgba(32, 32, 32, 0.99);
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.55);
  }

  .toggle-item {
    justify-content: space-between;
    gap: 10px;
  }

  .check {
    min-width: 14px;
    color: #7aa2ff;
    font-size: 13px;
    text-align: right;
  }

  .layer-menu {
    position: absolute;
    right: 8px;
    z-index: 6;
    box-sizing: border-box;
    width: 200px;
    padding: 6px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 12px;
    background-color: rgba(32, 32, 32, 0.99);
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.55);
  }

  .menu-item {
    display: flex;
    align-items: center;
    box-sizing: border-box;
    width: 100%;
    min-height: 34px;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    outline: none;
    background: transparent;
    color: #e8e8e8;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
    touch-action: manipulation;
  }

  .menu-item:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .menu-item:focus-visible {
    background-color: rgba(255, 255, 255, 0.12);
  }

  .menu-item:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .menu-item:disabled:hover {
    background: transparent;
  }
</style>
