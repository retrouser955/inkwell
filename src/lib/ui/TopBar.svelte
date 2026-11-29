<script lang="ts">
  import { tools } from "$lib/state/tools.svelte";
  import { color } from "$lib/state/color.svelte";
  import { project } from "$lib/state/project.svelte";
  import { layers } from "$lib/state/layers.svelte";
  import type { ImageBackground } from "$lib/engine/export";
  import BrushPicker from "./BrushPicker.svelte";
  import ColorPanel from "./ColorPanel.svelte";
  import ExportMenu from "./ExportMenu.svelte";
  import LayersPanel from "./LayersPanel.svelte";
  import StabilizationPopover from "./StabilizationPopover.svelte";
  import type { StabilizerMode } from "$lib/engine/stabilizer";

  interface Props {
    canUndo: boolean;
    canRedo: boolean;
    onUndo: () => void;
    onRedo: () => void;
    onNotice: (message: string) => void;
    onImportImages: (files: File[]) => void;
    onOpenGallery?: () => void;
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
    onImportImages,
    onOpenGallery = () => {},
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
  let barElement = $state<HTMLElement | null>(null);
  let stabAnchorElement = $state<HTMLDivElement | null>(null);

  function flipCanvas(axis: "h" | "v"): void {
    if (layers.flipDocument(axis)) onNotice("Canvas flipped");
  }

  function activateSelect(): void {
    tools.selectTool("select");
    colorOpen = false;
    brushOpen = false;
    layersOpen = false;
    stabilizationOpen = false;
  }

  $effect(() => {
    if (
      !colorOpen &&
      !brushOpen &&
      !layersOpen &&
      !stabilizationOpen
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
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      colorOpen = false;
      brushOpen = false;
      layersOpen = false;
      stabilizationOpen = false;
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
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
    class="text-button"
    title="Project gallery"
    onclick={onOpenGallery}
  >
    Gallery
  </button>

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
