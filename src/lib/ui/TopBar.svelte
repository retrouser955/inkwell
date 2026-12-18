<script lang="ts">
  import { tools } from "$lib/state/tools.svelte";
  import { color } from "$lib/state/color.svelte";
  import { project } from "$lib/state/project.svelte";
  import { layers } from "$lib/state/layers.svelte";
  import { references } from "$lib/state/references.svelte";
  import type { ImageBackground } from "$lib/engine/export";
  import AccountMenu from "./AccountMenu.svelte";
  import BrushPicker from "./BrushPicker.svelte";
  import ColorPanel from "./ColorPanel.svelte";
  import ExportMenu from "./ExportMenu.svelte";
  import LayersPanel from "./LayersPanel.svelte";
  import PresenceBar from "./PresenceBar.svelte";
  import StabilizationPopover from "./StabilizationPopover.svelte";
  import type { StabilizerMode } from "$lib/engine/stabilizer";

  interface Props {
    canUndo: boolean;
    canRedo: boolean;
    onUndo: () => void;
    onRedo: () => void;
    onNotice: (message: string) => void;
    onRequestImport: (files: File[]) => void;
    /** Layers panel import: always goes straight to layers, no chooser. */
    onImportImages: (files: File[]) => void;
    /** Top-bar "Reference" button: adds picked files as reference windows. */
    onAddReferences: (files: File[]) => void;
    onToggleReferences: () => void;
    onOpenGallery?: () => void;
    onSelectEyedropper: () => void;
    onExportPng: (background: ImageBackground) => Promise<string | null>;
    onExportJpg: (quality: number) => Promise<string | null>;
    onExportProject: () => Promise<string | null>;
  }

  let {
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    onNotice,
    onRequestImport,
    onImportImages,
    onAddReferences,
    onToggleReferences,
    onOpenGallery = () => {},
    onSelectEyedropper,
    onExportPng,
    onExportJpg,
    onExportProject,
  }: Props = $props();

  const saveStatus = $derived(
    project.saving ? "Saving..." : project.dirty ? "Unsaved" : "Saved",
  );

  const MODE_LABELS: Record<StabilizerMode, string> = {
    off: "Off",
    smooth: "Smooth",
    average: "Average",
    rope: "Rope",
  };

  const stabilization = $derived(tools.stabilization);
  const stabilizationPercent = $derived(
    Math.round(stabilization.amount * 100),
  );
  const stabilizationTitle = $derived(
    `Stabilization: ${MODE_LABELS[stabilization.mode]} ${stabilizationPercent}%`,
  );

  let colorOpen = $state(false);
  let brushOpen = $state(false);
  let layersOpen = $state(false);
  let stabilizationOpen = $state(false);
  let eyedropperOpen = $state(false);
  let barElement = $state<HTMLElement | null>(null);
  let importInput = $state<HTMLInputElement | null>(null);
  let referenceInput = $state<HTMLInputElement | null>(null);
  let stabAnchorElement = $state<HTMLDivElement | null>(null);
  let eyedropperAnchorElement = $state<HTMLDivElement | null>(null);

  const EYEDROPPER_SIZES = [1, 3, 5, 9] as const;

  let eyedropperPressTimer: ReturnType<typeof setTimeout> | null = null;
  let suppressEyedropperClick = false;

  function cancelEyedropperPress(): void {
    if (eyedropperPressTimer !== null) {
      clearTimeout(eyedropperPressTimer);
      eyedropperPressTimer = null;
    }
  }

  function openEyedropperOptions(): void {
    brushOpen = false;
    colorOpen = false;
    layersOpen = false;
    stabilizationOpen = false;
    eyedropperOpen = true;
  }

  function beginEyedropperPress(): void {
    cancelEyedropperPress();
    suppressEyedropperClick = false;
    eyedropperPressTimer = setTimeout(() => {
      eyedropperPressTimer = null;
      suppressEyedropperClick = true;
      openEyedropperOptions();
    }, 500);
  }

  function onEyedropperClick(): void {
    cancelEyedropperPress();
    if (suppressEyedropperClick) {
      suppressEyedropperClick = false;
      return;
    }

    eyedropperOpen = false;
    onSelectEyedropper();
  }

  function flipCanvas(axis: "h" | "v"): void {
    if (layers.flipDocument(axis)) onNotice("Canvas flipped");
  }

  function handleImportInput(event: Event): void {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) return;

    const files = input.files ? Array.from(input.files) : [];
    // Reset first so choosing the same file again still fires `change`.
    input.value = "";

    if (files.length > 0) onRequestImport(files);
  }

  function handleReferenceInput(event: Event): void {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) return;

    const files = input.files ? Array.from(input.files) : [];
    // Reset first so choosing the same file again still fires `change`.
    input.value = "";

    if (files.length > 0) onAddReferences(files);
  }

  function closePanels(): void {
    brushOpen = false;
    colorOpen = false;
    layersOpen = false;
    stabilizationOpen = false;
    eyedropperOpen = false;
  }

  function activateSelect(): void {
    tools.selectTool("select");
    colorOpen = false;
    brushOpen = false;
    layersOpen = false;
    stabilizationOpen = false;
    eyedropperOpen = false;
  }

  $effect(() => {
    if (
      !colorOpen &&
      !brushOpen &&
      !layersOpen &&
      !stabilizationOpen &&
      !eyedropperOpen
    ) {
      return;
    }

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        barElement &&
        target instanceof Node &&
        barElement.contains(target)
      ) {
        return;
      }
      colorOpen = false;
      brushOpen = false;
      layersOpen = false;
      stabilizationOpen = false;
      eyedropperOpen = false;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      colorOpen = false;
      brushOpen = false;
      layersOpen = false;
      stabilizationOpen = false;
      eyedropperOpen = false;
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  });

  $effect(() => {
    if (!eyedropperOpen) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        eyedropperAnchorElement &&
        target instanceof Node &&
        eyedropperAnchorElement.contains(target)
      ) {
        return;
      }
      eyedropperOpen = false;
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  });

  $effect(() => {
    if (!stabilizationOpen) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        stabAnchorElement &&
        target instanceof Node &&
        stabAnchorElement.contains(target)
      ) {
        return;
      }
      stabilizationOpen = false;
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  });
</script>

<header class="topbar" bind:this={barElement}>
  <div class="tool-group">
    <div class="brush-anchor">
      <button
        type="button"
        class="icon-button"
        class:active={tools.tool === "brush"}
        aria-label="Brush library"
        aria-expanded={brushOpen}
        title="Brush library"
        onclick={() => {
          if (tools.tool !== "brush") {
            tools.selectTool("brush");
          }
          colorOpen = false;
          layersOpen = false;
          stabilizationOpen = false;
          eyedropperOpen = false;
          brushOpen = !brushOpen;
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 20c3.5-.5 6-2.2 7-6l4-4 3-3 3 3-3 3-4 4c-3.8 1-5.5 3.5-6 7z"></path>
          <path d="M14 7l3 3"></path>
        </svg>
      </button>

      {#if brushOpen}
        <div class="brush-popover">
          <BrushPicker
            onClose={() => {
              brushOpen = false;
            }}
          />
        </div>
      {/if}
    </div>

    <button
      type="button"
      class="icon-button"
      class:active={tools.tool === "eraser"}
      aria-label="Eraser"
      aria-pressed={tools.tool === "eraser"}
      title="Eraser"
      onclick={() => {
        tools.selectTool("eraser");
        brushOpen = false;
        colorOpen = false;
        layersOpen = false;
        stabilizationOpen = false;
        eyedropperOpen = false;
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 15l6.5-6.5 6 6L13 19H8l-3-3z"></path>
        <path d="M11.5 8.5l6 6"></path>
      </svg>
    </button>

    <button
      type="button"
      class="text-button select-tool-button"
      class:active={tools.tool === "select"}
      aria-pressed={tools.tool === "select"}
      title="Selection tools"
      onclick={activateSelect}
    >
      Select
    </button>

    <div class="eyedropper-anchor" bind:this={eyedropperAnchorElement}>
      <button
        type="button"
        class="icon-button"
        class:active={tools.tool === "eyedropper"}
        aria-label="Eyedropper"
        aria-pressed={tools.tool === "eyedropper"}
        aria-expanded={eyedropperOpen}
        title="Eyedropper (I, hold Alt)"
        onpointerdown={beginEyedropperPress}
        onpointerup={cancelEyedropperPress}
        onpointerleave={cancelEyedropperPress}
        onpointercancel={cancelEyedropperPress}
        onclick={onEyedropperClick}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14 4l6 6"></path>
          <path d="M15.5 3.5a2.1 2.1 0 0 1 3 0l2 2a2.1 2.1 0 0 1 0 3L18 11"></path>
          <path d="M17 8L7.5 17.5 5 21l1-4.5L15 7"></path>
        </svg>
      </button>

      <button
        type="button"
        class="eyedropper-menu-button"
        aria-label="Eyedropper options"
        aria-expanded={eyedropperOpen}
        title="Eyedropper options"
        onclick={() => {
          cancelEyedropperPress();
          if (eyedropperOpen) {
            eyedropperOpen = false;
          } else {
            openEyedropperOptions();
          }
        }}
      >
        <span aria-hidden="true">⋯</span>
      </button>

      {#if eyedropperOpen}
        <div class="eyedropper-popover">
          <span class="option-title">Sample size</span>
          <div class="option-row">
            {#each EYEDROPPER_SIZES as size (size)}
              <button
                type="button"
                class="option-button size"
                class:active={tools.eyedropperSize === size}
                aria-pressed={tools.eyedropperSize === size}
                onclick={() => {
                  tools.eyedropperSize = size;
                }}
              >
                {size}
              </button>
            {/each}
          </div>

          <span class="option-title">Sample from</span>
          <div class="option-row">
            <button
              type="button"
              class="option-button"
              class:active={tools.eyedropperSource === "all"}
              aria-pressed={tools.eyedropperSource === "all"}
              onclick={() => {
                tools.eyedropperSource = "all";
              }}
            >
              All layers
            </button>
            <button
              type="button"
              class="option-button"
              class:active={tools.eyedropperSource === "layer"}
              aria-pressed={tools.eyedropperSource === "layer"}
              onclick={() => {
                tools.eyedropperSource = "layer";
              }}
            >
              Current layer
            </button>
          </div>

          <span class="option-title">Gestures</span>
          <button
            type="button"
            class="option-toggle"
            class:active={tools.holdToPick}
            aria-pressed={tools.holdToPick}
            onclick={() => tools.setHoldToPick(!tools.holdToPick)}
          >
            <span>Hold to pick color</span>
            <span class="toggle-state">
              {tools.holdToPick ? "On" : "Off"}
            </span>
          </button>
          <button
            type="button"
            class="option-toggle"
            class:active={tools.barrelButtonPicks}
            aria-pressed={tools.barrelButtonPicks}
            onclick={() => {
              tools.setBarrelButtonPicks(!tools.barrelButtonPicks);
            }}
          >
            <span>Barrel button picks color</span>
            <span class="toggle-state">
              {tools.barrelButtonPicks ? "On" : "Off"}
            </span>
          </button>
        </div>
      {/if}
    </div>

    <div class="stab-anchor" bind:this={stabAnchorElement}>
      <button
        type="button"
        class="icon-button stab-button"
        aria-label="Stabilization"
        aria-expanded={stabilizationOpen}
        title={stabilizationTitle}
        onclick={() => {
          brushOpen = false;
          colorOpen = false;
          layersOpen = false;
          stabilizationOpen = !stabilizationOpen;
          eyedropperOpen = false;
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 12C5 7 7 7 9 12S13 17 15 12S19 7 21 12"></path>
        </svg>
        <span class="stab-percent">{stabilizationPercent}%</span>
      </button>

      {#if stabilizationOpen}
        <div class="stab-popover">
          <StabilizationPopover />
        </div>
      {/if}
    </div>
  </div>

  <div class="spacer"></div>

  <button
    type="button"
    class="icon-button"
    aria-label="Import image"
    title="Import image"
    onclick={() => {
      brushOpen = false;
      colorOpen = false;
      layersOpen = false;
      stabilizationOpen = false;
      eyedropperOpen = false;
      importInput?.click();
    }}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3.5" y="5" width="17" height="14" rx="2.5"></rect>
      <circle cx="8.5" cy="9.5" r="1.4"></circle>
      <path d="M5 16.5l4.5-4.5 3.5 3.5 2.5-2.5 3.5 3.5"></path>
    </svg>
  </button>

  <input
    class="file-input"
    type="file"
    accept="image/png,image/jpeg,image/webp"
    multiple
    bind:this={importInput}
    onchange={handleImportInput}
    aria-hidden="true"
    tabindex="-1"
  />

  <input
    class="file-input"
    type="file"
    accept="image/png,image/jpeg,image/webp"
    multiple
    bind:this={referenceInput}
    onchange={handleReferenceInput}
    aria-hidden="true"
    tabindex="-1"
  />

  <button
    type="button"
    class="text-button"
    class:active={references.count > 0 && !references.hidden}
    title={references.canAdd
      ? "Add a reference image"
      : "Reference limit reached (4)"}
    disabled={!references.canAdd}
    onclick={() => {
      closePanels();
      referenceInput?.click();
    }}
  >
    Reference
  </button>

  {#if references.count > 0}
    <button
      type="button"
      class="text-button"
      class:active={!references.hidden}
      title={references.hidden
        ? "Show references (Shift+Tab)"
        : "Hide references (Shift+Tab)"}
      onclick={() => {
        closePanels();
        onToggleReferences();
      }}
    >
      {references.hidden ? "Show all" : "Hide all"}
    </button>
  {/if}

  <button
    type="button"
    class="text-button"
    title="Project gallery"
    onclick={onOpenGallery}
  >
    Gallery
  </button>

  <PresenceBar />

  <AccountMenu {onNotice} />

  <ExportMenu
    {onExportPng}
    {onExportJpg}
    {onExportProject}
    {onNotice}
  />

  <span
    class="save-status"
    class:saving={project.saving}
    class:unsaved={project.dirty && !project.saving}
    class:error={project.error.length > 0}
    title={project.error || saveStatus}
  >
    {saveStatus}
  </span>

  <button
    type="button"
    class="icon-button"
    aria-label="Save project"
    title="Save (Ctrl+S)"
    disabled={project.saving}
    onclick={() => {
      void project.saveNow();
    }}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 4h11l3 3v13H5V4z"></path>
      <path d="M8 4v5h7V4"></path>
      <path d="M8 20v-6h8v6"></path>
    </svg>
  </button>

  <button
    type="button"
    class="icon-button"
    aria-label="Undo"
    title="Undo"
    disabled={!canUndo}
    onclick={onUndo}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 7L4 12l5 5"></path>
      <path d="M4 12h9a5 5 0 0 1 0 10h-2"></path>
    </svg>
  </button>

  <button
    type="button"
    class="icon-button"
    aria-label="Redo"
    title="Redo"
    disabled={!canRedo}
    onclick={onRedo}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M15 7l5 5-5 5"></path>
      <path d="M20 12h-9a5 5 0 0 0 0 10h2"></path>
    </svg>
  </button>

  <button
    type="button"
    class="icon-button"
    aria-label="Flip canvas horizontally"
    title="Flip canvas horizontally (Ctrl+Shift+H)"
    onclick={() => flipCanvas("h")}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M9 6L4 12l5 6z"></path>
      <path d="M15 6l5 6-5 6z"></path>
      <line x1="12" y1="3" x2="12" y2="21" stroke-dasharray="2.5 2.5"></line>
    </svg>
  </button>

  <button
    type="button"
    class="icon-button"
    aria-label="Flip canvas vertically"
    title="Flip canvas vertically (Ctrl+Shift+V)"
    onclick={() => flipCanvas("v")}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 9l6-5 6 5z"></path>
      <path d="M6 15l6 5 6-5z"></path>
      <line x1="3" y1="12" x2="21" y2="12" stroke-dasharray="2.5 2.5"></line>
    </svg>
  </button>

  <div class="color-anchor">
    <button
      type="button"
      class="swatch-button"
      aria-label="Color"
      aria-expanded={colorOpen}
      title="Color"
      onclick={() => {
        brushOpen = false;
        layersOpen = false;
        stabilizationOpen = false;
        eyedropperOpen = false;
        colorOpen = !colorOpen;
      }}
    >
      <span
        class="swatch-dot"
        style={`background-color:${color.hex}`}
      ></span>
    </button>

    {#if colorOpen}
      <div class="popover">
        <ColorPanel />
      </div>
    {/if}
  </div>

  <button
    type="button"
    class="icon-button"
    aria-label="Layers"
    aria-expanded={layersOpen}
    title="Layers"
    onclick={() => {
      brushOpen = false;
      colorOpen = false;
      stabilizationOpen = false;
      eyedropperOpen = false;
      layersOpen = !layersOpen;
    }}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 4l8 4-8 4-8-4 8-4z"></path>
      <path d="M4 12l8 4 8-4"></path>
      <path d="M4 16l8 4 8-4"></path>
    </svg>
  </button>

  {#if layersOpen}
    <LayersPanel {onNotice} {onImportImages} />
  {/if}
</header>

<style>
  .topbar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: 3;
    display: flex;
    align-items: center;
    gap: 4px;
    box-sizing: border-box;
    height: 56px;
    padding: 0 10px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    background-color: rgba(18, 18, 18, 0.72);
    backdrop-filter: blur(12px);
    pointer-events: auto;
  }

  .tool-group {
    display: flex;
    gap: 4px;
    align-items: center;
  }

  .spacer {
    flex: 1;
  }

  .save-status {
    min-width: 68px;
    color: rgba(255, 255, 255, 0.55);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    text-align: right;
    white-space: nowrap;
    user-select: none;
  }

  .save-status.unsaved {
    color: rgba(255, 205, 120, 0.9);
  }

  .save-status.saving {
    color: rgba(140, 195, 255, 0.9);
  }

  .save-status.error {
    color: #ff8a80;
  }

  .file-input {
    display: none;
  }

  .text-button {
    height: 36px;
    padding: 0 14px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 9px;
    background: transparent;
    color: rgba(255, 255, 255, 0.78);
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
  }

  .text-button:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .text-button.active {
    border-color: rgba(255, 255, 255, 0.3);
    background-color: rgba(255, 255, 255, 0.18);
    color: #ffffff;
  }

  .select-tool-button {
    height: 40px;
  }

  .icon-button,
  .swatch-button {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 10px;
    outline: none;
    background: transparent;
    color: rgba(255, 255, 255, 0.8);
    cursor: pointer;
    touch-action: manipulation;
  }

  .icon-button:hover,
  .swatch-button:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .icon-button:focus-visible,
  .swatch-button:focus-visible {
    background-color: rgba(255, 255, 255, 0.12);
  }

  .icon-button.active {
    background-color: rgba(255, 255, 255, 0.18);
    color: #ffffff;
  }

  .icon-button:disabled {
    opacity: 0.3;
    cursor: default;
  }

  .icon-button:disabled:hover {
    background: transparent;
  }

  .icon-button svg {
    width: 22px;
    height: 22px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .swatch-dot {
    width: 28px;
    height: 28px;
    border: 2px solid rgba(255, 255, 255, 0.85);
    border-radius: 50%;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
  }

  .color-anchor {
    position: relative;
  }

  .brush-anchor {
    position: relative;
  }

  .eyedropper-anchor {
    position: relative;
  }

  .eyedropper-menu-button {
    position: absolute;
    right: -2px;
    bottom: -2px;
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 50%;
    background-color: rgba(30, 30, 30, 0.95);
    color: rgba(255, 255, 255, 0.7);
    font-size: 11px;
    line-height: 1;
    cursor: pointer;
    touch-action: manipulation;
  }

  .eyedropper-menu-button:hover {
    background-color: rgba(60, 60, 60, 0.98);
    color: #ffffff;
  }

  .eyedropper-popover {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    z-index: 4;
    display: grid;
    gap: 8px;
    width: 220px;
    max-width: calc(100vw - 16px);
    box-sizing: border-box;
    padding: 10px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 12px;
    background-color: rgba(24, 24, 24, 0.97);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
    pointer-events: auto;
  }

  .option-title {
    color: rgba(255, 255, 255, 0.5);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .option-row {
    display: flex;
    gap: 4px;
  }

  .option-button {
    flex: 1;
    height: 32px;
    padding: 0 8px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 7px;
    background: transparent;
    color: rgba(255, 255, 255, 0.72);
    font-size: 11px;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
  }

  .option-button.size {
    flex: 0 0 34px;
    padding: 0;
    font-variant-numeric: tabular-nums;
  }

  .option-button:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .option-button.active {
    border-color: rgba(255, 255, 255, 0.34);
    background-color: rgba(255, 255, 255, 0.2);
    color: #ffffff;
  }

  .option-toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    min-height: 32px;
    padding: 0 8px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 7px;
    background: transparent;
    color: rgba(255, 255, 255, 0.72);
    font-size: 11px;
    text-align: left;
    cursor: pointer;
    touch-action: manipulation;
  }

  .option-toggle:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .option-toggle.active {
    border-color: rgba(255, 255, 255, 0.34);
    background-color: rgba(255, 255, 255, 0.16);
    color: #ffffff;
  }

  .toggle-state {
    flex: 0 0 auto;
    color: rgba(255, 255, 255, 0.55);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .option-toggle.active .toggle-state {
    color: rgba(160, 210, 255, 0.95);
  }

  .stab-anchor {
    position: relative;
  }

  .stab-button {
    display: flex;
    align-items: center;
    gap: 4px;
    width: auto;
    min-width: 56px;
    padding: 0 8px;
  }

  .stab-button svg {
    width: 16px;
    height: 16px;
  }

  .stab-percent {
    color: rgba(255, 255, 255, 0.7);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
  }

  .stab-popover {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    z-index: 4;
    pointer-events: auto;
  }

  .brush-popover {
    position: absolute;
    top: calc(100% + 8px);
    left: 0;
    z-index: 4;
    pointer-events: auto;
  }

  .popover {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    width: 300px;
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 72px);
    box-sizing: border-box;
    padding: 12px;
    overflow-y: auto;
    overscroll-behavior: contain;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 14px;
    background-color: rgba(24, 24, 24, 0.96);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
    pointer-events: auto;
  }
</style>
