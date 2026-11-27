<main class="workspace">
  <canvas class="canvas"></canvas>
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
