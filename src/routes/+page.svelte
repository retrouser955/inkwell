<script lang="ts">
  import {
    BrushEngine,
    DEFAULT_BRUSH_SETTINGS,
    type BrushMode,
    type BrushSettings,
  } from "$lib/engine/brush";
  import { Document } from "$lib/engine/document";
  import { History } from "$lib/engine/history";
  import { ViewportInput } from "$lib/engine/input";
  import { Canvas2DRenderer } from "$lib/engine/renderer";
  import { Viewport } from "$lib/engine/viewport";

  let canvasElement = $state<HTMLCanvasElement | null>(null);
  let brushEngine = $state<BrushEngine | null>(null);
  let history = $state<History | null>(null);
  let canUndo = $state(false);
  let canRedo = $state(false);
  let toolMode = $state<BrushMode>("brush");
  let brushColor = $state("#1a1a1a");
  let brushSize = $state(DEFAULT_BRUSH_SETTINGS.size);
  let brushOpacity = $state(DEFAULT_BRUSH_SETTINGS.opacity);

  const brushSettings: BrushSettings = { ...DEFAULT_BRUSH_SETTINGS };

  $effect(() => {
    const canvas = canvasElement;
    if (!canvas) return;

    const inkDocument = new Document(2048, 2048);
    const viewport = new Viewport();
    const renderer = new Canvas2DRenderer(canvas, inkDocument, viewport);
    const historyManager = new History(inkDocument, () => {
      renderer.markDirty();
      canUndo = historyManager.canUndo;
      canRedo = historyManager.canRedo;
    });
    const brush = new BrushEngine(
      inkDocument,
      brushSettings,
      historyManager,
      () => renderer.markDirty(),
    );
    const input = new ViewportInput(
      canvas,
      viewport,
      brush,
      historyManager,
      () => renderer.markDirty(),
    );

    brushEngine = brush;
    history = historyManager;

    let hasFitted = false;

    const applySize = () => {
      const bounds = canvas.getBoundingClientRect();
      const screenWidth = Math.max(1, bounds.width);
      const screenHeight = Math.max(1, bounds.height);

      renderer.resize(
        screenWidth,
        screenHeight,
        window.devicePixelRatio || 1,
      );

      if (!hasFitted && screenWidth > 1 && screenHeight > 1) {
        viewport.fit(
          inkDocument.width,
          inkDocument.height,
          screenWidth,
          screenHeight,
          48,
        );
        hasFitted = true;
        renderer.markDirty();
      }
    };

    applySize();

    const resizeObserver = new ResizeObserver(applySize);
    resizeObserver.observe(canvas);
    window.addEventListener("resize", applySize);

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", applySize);
      input.destroy();
      renderer.destroy();
      brushEngine = null;
      history = null;
      canUndo = false;
      canRedo = false;
    };
  });

  $effect(() => {
    brushSettings.size = brushSize;
    brushSettings.opacity = brushOpacity;

    const engine = brushEngine;
    if (engine) {
      engine.color = brushColor;
      engine.mode = toolMode;
    }
  });
</script>

<main class="workspace">
  <canvas class="canvas" bind:this={canvasElement}></canvas>

  <div class="debug-tools">
    <label class="debug-row">
      <span>Color</span>
      <input type="color" bind:value={brushColor} />
    </label>
    <label class="debug-row">
      <span>Size</span>
      <input type="range" min="1" max="256" step="1" bind:value={brushSize} />
    </label>
    <label class="debug-row">
      <span>Opacity</span>
      <input
        type="range"
        min="0"
        max="1"
        step="0.01"
        bind:value={brushOpacity}
      />
    </label>

    <div class="debug-actions">
      <button
        type="button"
        disabled={!canUndo}
        onclick={() => {
          history?.undo();
        }}>Undo</button
      >
      <button
        type="button"
        disabled={!canRedo}
        onclick={() => {
          history?.redo();
        }}>Redo</button
      >
      <button
        type="button"
        class:active={toolMode === "brush"}
        onclick={() => {
          toolMode = "brush";
        }}>Brush</button
      >
      <button
        type="button"
        class:active={toolMode === "eraser"}
        onclick={() => {
          toolMode = "eraser";
        }}>Eraser</button
      >
    </div>
  </div>

  <span class="brand">Inkwell</span>
</main>

<style>
  .workspace {
    position: fixed;
    inset: 0;
    background-color: #2b2b2b;
  }

  .canvas {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
  }

  .debug-tools {
    position: absolute;
    top: 12px;
    left: 12px;
    z-index: 1;
    display: grid;
    gap: 6px;
    padding: 10px 12px;
    border-radius: 8px;
    background-color: rgba(20, 20, 20, 0.78);
    color: #e6e6e6;
    font-size: 12px;
    touch-action: auto;
    user-select: auto;
  }

  .debug-row {
    display: grid;
    grid-template-columns: 52px 132px;
    align-items: center;
    gap: 8px;
  }

  .debug-tools input[type="color"] {
    width: 40px;
    height: 24px;
    padding: 0;
    border: 0;
    background: none;
  }

  .debug-tools input[type="range"] {
    width: 132px;
    margin: 0;
  }

  .debug-actions {
    grid-column: 1 / -1;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
  }

  .debug-tools button {
    padding: 4px 6px;
    border: 1px solid #555555;
    border-radius: 4px;
    background-color: #333333;
    color: #eeeeee;
    font: inherit;
    font-size: 11px;
    cursor: pointer;
  }

  .debug-tools button:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .debug-tools button.active {
    border-color: #6d93c9;
    background-color: #4a6fa5;
  }

  .brand {
    position: absolute;
    left: 16px;
    bottom: 12px;
    color: #e6e6e6;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.04em;
    opacity: 0.75;
    pointer-events: none;
  }
</style>
