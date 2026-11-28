<script lang="ts">
  import { tools } from "$lib/state/tools.svelte";
  import type { SelectShape } from "$lib/engine/selection/selectTool";
  import type { SelectMode } from "$lib/engine/selection/selection";

  interface Props {
    hasSelection: boolean;
    transformActive: boolean;
    onSelectAll: () => void;
    onDeselect: () => void;
    onInvert: () => void;
    onFeather: (radiusPx: number) => void;
    onTransform: () => void;
    onClear: () => void;
    onFill: () => void;
    onCut: () => void;
    onCopy: () => void;
    onPaste: () => void;
    onDuplicateToLayer: () => void;
    onTransformDone: () => void;
    onTransformCancel: () => void;
    onTransformFlip: (axis: "h" | "v") => void;
  }

  let {
    hasSelection,
    transformActive,
    onSelectAll,
    onDeselect,
    onInvert,
    onFeather,
    onTransform,
    onClear,
    onFill,
    onCut,
    onCopy,
    onPaste,
    onDuplicateToLayer,
    onTransformDone,
    onTransformCancel,
    onTransformFlip,
  }: Props = $props();

  const SHAPES: readonly { id: SelectShape; label: string }[] = [
    { id: "rect", label: "Rect" },
    { id: "ellipse", label: "Ellipse" },
    { id: "lasso", label: "Lasso" },
    { id: "wand", label: "Wand" },
  ];

  const MODES: readonly { id: SelectMode; label: string }[] = [
    { id: "replace", label: "New" },
    { id: "add", label: "Add" },
    { id: "subtract", label: "Subtract" },
    { id: "intersect", label: "Intersect" },
  ];

  let featherOpen = $state(false);
  let featherRadius = $state(8);
  let featherAnchor = $state<HTMLDivElement | null>(null);
  let editOpen = $state(false);
  let editAnchor = $state<HTMLDivElement | null>(null);

  function activateSelect(): void {
    tools.setTool("select");
  }

  function chooseShape(shape: SelectShape): void {
    tools.selectShape = shape;
    activateSelect();
  }

  function chooseMode(mode: SelectMode): void {
    tools.selectMode = mode;
    activateSelect();
  }

  function toggleFeather(): void {
    editOpen = false;
    featherOpen = !featherOpen;
  }

  function toggleEdit(): void {
    featherOpen = false;
    editOpen = !editOpen;
  }

  function applyFeather(): void {
    if (hasSelection) onFeather(featherRadius);
    featherOpen = false;
  }

  function runEdit(action: () => void): void {
    editOpen = false;
    action();
  }

  $effect(() => {
    if (!featherOpen && !editOpen) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (featherOpen && featherAnchor?.contains(target)) return;
      if (editOpen && editAnchor?.contains(target)) return;
      featherOpen = false;
      editOpen = false;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      featherOpen = false;
      editOpen = false;
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  });
</script>

{#if transformActive}
  <div class="selection-bar" role="toolbar" aria-label="Transform selection">
    <div class="group">
      <button
        type="button"
        class="bar-button toggle"
        class:active={tools.transformUniform}
        aria-pressed={tools.transformUniform}
        onclick={() => {
          tools.transformUniform = !tools.transformUniform;
        }}
      >
        Uniform
      </button>
      <button
        type="button"
        class="bar-button toggle"
        class:active={tools.transformSnap}
        aria-pressed={tools.transformSnap}
        onclick={() => {
          tools.transformSnap = !tools.transformSnap;
        }}
      >
        Snap
      </button>
    </div>

    <div class="group">
      <button
        type="button"
        class="bar-button"
        onclick={() => onTransformFlip("h")}
      >
        Flip H
      </button>
      <button
        type="button"
        class="bar-button"
        onclick={() => onTransformFlip("v")}
      >
        Flip V
      </button>
    </div>

    <div class="group end">
      <button type="button" class="bar-button" onclick={onTransformCancel}>
        Cancel
      </button>
      <button
        type="button"
        class="bar-button primary"
        onclick={onTransformDone}
      >
        Done
      </button>
    </div>
  </div>
{:else}
  <div class="selection-bar" role="toolbar" aria-label="Selection tools">
    <div class="group">
      {#each SHAPES as shape (shape.id)}
        <button
          type="button"
          class="bar-button"
          class:active={tools.selectShape === shape.id}
          aria-pressed={tools.selectShape === shape.id}
          onclick={() => chooseShape(shape.id)}
        >
          {shape.label}
        </button>
      {/each}
    </div>

    <div class="group">
      {#each MODES as mode (mode.id)}
        <button
          type="button"
          class="bar-button mode-button"
          class:active={tools.selectMode === mode.id}
          aria-pressed={tools.selectMode === mode.id}
          onclick={() => chooseMode(mode.id)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {#if mode.id === "replace"}
              <rect x="5" y="5" width="14" height="14" rx="1"></rect>
            {:else if mode.id === "add"}
              <rect x="4" y="4" width="11" height="11" rx="1"></rect>
              <rect x="9" y="9" width="11" height="11" rx="1"></rect>
              <path d="M14 7v4M12 9h4"></path>
            {:else if mode.id === "subtract"}
              <rect x="4" y="4" width="11" height="11" rx="1"></rect>
              <rect x="9" y="9" width="11" height="11" rx="1"></rect>
              <path d="M12 14h4"></path>
            {:else}
              <rect x="4" y="4" width="11" height="11" rx="1"></rect>
              <rect x="9" y="9" width="11" height="11" rx="1"></rect>
              <rect
                x="9"
                y="9"
                width="6"
                height="6"
                class="intersect"
              ></rect>
            {/if}
          </svg>
          <span>{mode.label}</span>
        </button>
      {/each}
    </div>

    {#if tools.selectShape === "wand"}
      <div class="group wand-group">
        <label class="wand-tolerance">
          <span>Tolerance</span>
          <input
            type="range"
            min="0"
            max="255"
            step="1"
            bind:value={tools.wandTolerance}
          />
          <span class="value">{tools.wandTolerance}</span>
        </label>

        <button
          type="button"
          class="bar-button toggle"
          class:active={tools.wandContiguous}
          aria-pressed={tools.wandContiguous}
          onclick={() => {
            tools.wandContiguous = !tools.wandContiguous;
          }}
        >
          Contiguous
        </button>

        <div class="sample">
          <span>Sample</span>
          <button
            type="button"
            class="bar-button small"
            class:active={tools.wandSample === "layer"}
            aria-pressed={tools.wandSample === "layer"}
            onclick={() => {
              tools.wandSample = "layer";
            }}
          >
            Layer
          </button>
          <button
            type="button"
            class="bar-button small"
            class:active={tools.wandSample === "all"}
            aria-pressed={tools.wandSample === "all"}
            onclick={() => {
              tools.wandSample = "all";
            }}
          >
            All
          </button>
        </div>
      </div>
    {/if}

    <div class="group">
      <button type="button" class="bar-button" onclick={onSelectAll}>
        Select All
      </button>
      <button
        type="button"
        class="bar-button"
        disabled={!hasSelection}
        onclick={onDeselect}
      >
        Deselect
      </button>
      <button
        type="button"
        class="bar-button"
        disabled={!hasSelection}
        onclick={onInvert}
      >
        Invert
      </button>

      <div class="menu-anchor" bind:this={featherAnchor}>
        <button
          type="button"
          class="bar-button"
          class:active={featherOpen}
          disabled={!hasSelection}
          aria-expanded={featherOpen}
          onclick={toggleFeather}
        >
          Feather
        </button>

        {#if featherOpen}
          <div class="popover feather-popover">
            <span class="popover-title">Feather</span>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              bind:value={featherRadius}
              aria-label="Feather radius"
              onchange={applyFeather}
            />
            <span class="value">{featherRadius}px</span>
            <button
              type="button"
              class="apply-button"
              onclick={applyFeather}
            >
              Apply
            </button>
          </div>
        {/if}
      </div>

      <button
        type="button"
        class="bar-button primary"
        disabled={!hasSelection}
        onclick={onTransform}
      >
        Transform
      </button>
    </div>

    <div class="menu-anchor" bind:this={editAnchor}>
      <button
        type="button"
        class="bar-button"
        class:active={editOpen}
        aria-expanded={editOpen}
        onclick={toggleEdit}
      >
        Edit
      </button>

      {#if editOpen}
        <div class="popover edit-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            disabled={!hasSelection}
            onclick={() => runEdit(onClear)}
          >
            Clear
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!hasSelection}
            onclick={() => runEdit(onFill)}
          >
            Fill
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!hasSelection}
            onclick={() => runEdit(onCut)}
          >
            Cut
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!hasSelection}
            onclick={() => runEdit(onCopy)}
          >
            Copy
          </button>
          <button
            type="button"
            role="menuitem"
            onclick={() => runEdit(onPaste)}
          >
            Paste
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!hasSelection}
            onclick={() => runEdit(onDuplicateToLayer)}
          >
            Duplicate to Layer
          </button>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .selection-bar {
    position: absolute;
    left: 50%;
    bottom: 20px;
    z-index: 2;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 6px;
    box-sizing: border-box;
    width: max-content;
    max-width: min(1000px, calc(100vw - 32px));
    padding: 7px 10px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 16px;
    background-color: rgba(22, 22, 22, 0.92);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(12px);
    pointer-events: auto;
    transform: translateX(-50%);
    touch-action: none;
    user-select: none;
  }

  .group {
    display: flex;
    align-items: center;
    gap: 3px;
    padding-right: 6px;
    border-right: 1px solid rgba(255, 255, 255, 0.1);
  }

  .group.end {
    padding-right: 0;
    border-right: 0;
  }

  .bar-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    min-width: 44px;
    height: 44px;
    padding: 0 9px;
    border: 1px solid transparent;
    border-radius: 9px;
    background: transparent;
    color: rgba(255, 255, 255, 0.82);
    font: inherit;
    font-size: 12px;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
  }

  .bar-button:hover {
    background-color: rgba(255, 255, 255, 0.1);
  }

  .bar-button.active {
    border-color: rgba(255, 255, 255, 0.22);
    background-color: rgba(255, 255, 255, 0.18);
    color: #ffffff;
  }

  .bar-button.primary {
    border-color: rgba(130, 185, 255, 0.4);
    background-color: rgba(70, 130, 210, 0.35);
    color: #ffffff;
  }

  .bar-button.small {
    min-width: 44px;
    height: 36px;
    padding: 0 7px;
    font-size: 11px;
  }

  .bar-button:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .bar-button:disabled:hover {
    background: transparent;
  }

  .mode-button {
    min-width: 58px;
    padding: 0 7px;
    font-size: 11px;
  }

  .mode-button svg {
    width: 17px;
    height: 17px;
    flex: 0 0 auto;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .mode-button .intersect {
    fill: currentColor;
    opacity: 0.55;
    stroke: none;
  }

  .wand-group {
    gap: 8px;
  }

  .wand-tolerance {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 44px;
    color: rgba(255, 255, 255, 0.72);
    font-size: 11px;
  }

  .wand-tolerance input,
  .feather-popover input {
    width: 108px;
    accent-color: #6aa9ef;
  }

  .value {
    min-width: 30px;
    color: rgba(255, 255, 255, 0.9);
    font-variant-numeric: tabular-nums;
    text-align: right;
  }

  .sample {
    display: flex;
    align-items: center;
    gap: 3px;
    color: rgba(255, 255, 255, 0.6);
    font-size: 11px;
  }

  .menu-anchor {
    position: relative;
    display: flex;
    align-items: center;
  }

  .popover {
    position: absolute;
    bottom: calc(100% + 8px);
    left: 50%;
    z-index: 3;
    padding: 10px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 12px;
    background-color: rgba(28, 28, 28, 0.98);
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.5);
    transform: translateX(-50%);
  }

  .feather-popover {
    display: flex;
    align-items: center;
    gap: 8px;
    color: rgba(255, 255, 255, 0.72);
    font-size: 11px;
  }

  .popover-title {
    white-space: nowrap;
  }

  .apply-button {
    min-width: 44px;
    height: 36px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.12);
    color: #ffffff;
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }

  .edit-menu {
    display: flex;
    flex-direction: column;
    width: 210px;
    padding: 6px;
    transform: translateX(-100%);
    left: auto;
    right: 0;
  }

  .edit-menu button {
    min-height: 44px;
    padding: 0 12px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: rgba(255, 255, 255, 0.86);
    font: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }

  .edit-menu button:hover {
    background-color: rgba(255, 255, 255, 0.1);
  }

  .edit-menu button:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .edit-menu button:disabled:hover {
    background: transparent;
  }
</style>
