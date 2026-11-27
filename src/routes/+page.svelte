<script lang="ts">
  import { Document } from "$lib/engine/document";
  import { ViewportInput } from "$lib/engine/input";
  import { Canvas2DRenderer } from "$lib/engine/renderer";
  import { Viewport } from "$lib/engine/viewport";

  let canvasElement = $state<HTMLCanvasElement | null>(null);

  $effect(() => {
    const canvas = canvasElement;
    if (!canvas) return;

    const inkDocument = new Document(2048, 2048);
    const viewport = new Viewport();
    const renderer = new Canvas2DRenderer(canvas, inkDocument, viewport);
    const input = new ViewportInput(canvas, viewport, () =>
      renderer.markDirty(),
    );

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
    };
  });
</script>

<main class="workspace">
  <canvas class="canvas" bind:this={canvasElement}></canvas>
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
