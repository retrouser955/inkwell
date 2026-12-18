<script lang="ts">
  import {
    getPresetsByCategory,
    getBrushPreset,
  } from "$lib/engine/brushes/presets";
  import { getBrushPreview } from "$lib/engine/brushes/preview";
  import type { BrushCategory } from "$lib/engine/brushes/types";
  import { tools } from "$lib/state/tools.svelte";

  interface Props {
    onClose: () => void;
  }

  let { onClose }: Props = $props();

  const groupOrder: Array<{
    category: BrushCategory;
    label: string;
  }> = [
    { category: "pen", label: "Pens" },
    { category: "pencil", label: "Pencils" },
    { category: "paint", label: "Paint" },
    { category: "tools", label: "Tools" },
    { category: "eraser", label: "Eraser" },
  ];

  const groups = groupOrder.map((group) => ({
    ...group,
    presets: getPresetsByCategory(group.category),
  }));

  const previewRenderers = new Map<Element, () => void>();
  let previewObserver: IntersectionObserver | null = null;

  function ensurePreviewObserver(): IntersectionObserver {
    if (!previewObserver) {
      previewObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const render = previewRenderers.get(entry.target);
            previewRenderers.delete(entry.target);
            previewObserver?.unobserve(entry.target);
            render?.();
          }
        },
        { rootMargin: "200px" },
      );
    }
    return previewObserver;
  }

  function paintPreview(
    node: HTMLCanvasElement,
    presetId: string,
  ): void {
    const preview = getBrushPreview(getBrushPreset(presetId));
    node.width = preview.width;
    node.height = preview.height;
    node.getContext("2d")?.drawImage(preview, 0, 0);
  }

  /** Renders preset previews lazily as rows scroll into view. */
  function previewAction(node: HTMLCanvasElement, presetId: string) {
    let currentId = presetId;
    let painted = false;
    const render = () => {
      if (painted) return;
      painted = true;
      paintPreview(node, currentId);
    };

    if (typeof IntersectionObserver === "undefined") {
      render();
      return {
        update(nextId: string) {
          currentId = nextId;
          painted = false;
          render();
        },
        destroy() {},
      };
    }

    previewRenderers.set(node, render);
    ensurePreviewObserver().observe(node);
    return {
      update(nextId: string) {
        if (nextId === currentId) return;
        currentId = nextId;
        painted = false;
        paintPreview(node, currentId);
      },
      destroy() {
        previewRenderers.delete(node);
        previewObserver?.unobserve(node);
        if (previewRenderers.size === 0) {
          previewObserver?.disconnect();
          previewObserver = null;
        }
      },
    };
  }

  $effect(() => {
    return () => {
      previewObserver?.disconnect();
      previewObserver = null;
      previewRenderers.clear();
    };
  });

  function select(presetId: string): void {
    tools.selectBrush(presetId);
    onClose();
  }
</script>

<div class="brush-picker" role="dialog" aria-label="Brush library">
  {#each groups as group (group.category)}
    {#if group.presets.length > 0}
      <section class="group">
        <h3>{group.label}</h3>

        {#each group.presets as preset (preset.id)}
          <button
            type="button"
            class="brush-row"
            class:active={tools.activeBrushId === preset.id}
            onclick={() => select(preset.id)}
          >
            <span class="brush-name">{preset.name}</span>
            <canvas
              class="brush-preview"
              use:previewAction={preset.id}
              aria-hidden="true"
            ></canvas>
          </button>
        {/each}
      </section>
    {/if}
  {/each}
</div>

<style>
  .brush-picker {
    box-sizing: border-box;
    width: 380px;
    max-height: min(70vh, 560px);
    padding: 6px 8px;
    overflow-y: auto;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 14px;
    background-color: rgba(24, 24, 24, 0.98);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
    pointer-events: auto;
  }

  .group + .group {
    margin-top: 6px;
  }

  h3 {
    position: sticky;
    top: -6px;
    z-index: 1;
    margin: 0;
    padding: 8px 6px 6px;
    background-color: rgba(24, 24, 24, 0.98);
    color: rgba(255, 255, 255, 0.45);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .brush-row {
    display: flex;
    align-items: center;
    gap: 10px;
    box-sizing: border-box;
    width: 100%;
    min-height: 64px;
    padding: 6px;
    border: 0;
    border-radius: 10px;
    outline: none;
    background: transparent;
    color: #e8e8e8;
    cursor: pointer;
    text-align: left;
    pointer-events: auto;
  }

  .brush-row:hover {
    background-color: rgba(255, 255, 255, 0.06);
  }

  .brush-row.active {
    background-color: rgba(255, 255, 255, 0.12);
  }

  .brush-row:focus-visible {
    outline: 1px solid rgba(255, 255, 255, 0.35);
  }

  .brush-name {
    flex: 1;
    font-size: 13px;
  }

  .brush-preview {
    flex: none;
    width: 200px;
    height: 48px;
    border-radius: 6px;
    background-color: #f4f1ea;
  }
</style>
