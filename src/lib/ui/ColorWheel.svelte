<script lang="ts">
  import { hsvToRgb } from "$lib/engine/color";
  import { color } from "$lib/state/color.svelte";

  const SIZE = 260;
  const CENTER = SIZE / 2;
  const OUTER_RADIUS = 130;
  const RING_THICKNESS = 28;
  const INNER_RADIUS = OUTER_RADIUS - RING_THICKNESS;
  const SQUARE_SIZE = Math.floor(INNER_RADIUS * Math.SQRT2);
  const SQUARE_X = (SIZE - SQUARE_SIZE) / 2;
  const SQUARE_Y = SQUARE_X;
  const HUE_STOPS = [
    "#ff0000",
    "#ffff00",
    "#00ff00",
    "#00ffff",
    "#0000ff",
    "#ff00ff",
    "#ff0000",
  ];

  type PickMode = "hue" | "sv";

  let canvasElement = $state<HTMLCanvasElement | null>(null);

  let ringCache: OffscreenCanvas | null = null;
  let squareCache: OffscreenCanvas | null = null;
  let squareHue = Number.NaN;
  let cacheDpr = 0;
  let frameRequest = 0;

  let activePointerId: number | null = null;
  let mode: PickMode | null = null;
  let boundsLeft = 0;
  let boundsTop = 0;
  let boundsWidth = 1;
  let boundsHeight = 1;

  function scheduleDraw(): void {
    if (frameRequest !== 0) return;
    frameRequest = requestAnimationFrame(() => {
      frameRequest = 0;
      draw();
    });
  }

  function hueFromPoint(x: number, y: number): number {
    const degrees = (Math.atan2(y - CENTER, x - CENTER) * 180) / Math.PI + 90;
    return ((degrees % 360) + 360) % 360;
  }

  function buildRing(dpr: number): OffscreenCanvas {
    const canvas = new OffscreenCanvas(
      Math.round(SIZE * dpr),
      Math.round(SIZE * dpr),
    );
    const context = canvas.getContext("2d");
    if (!context) return canvas;

    context.scale(dpr, dpr);
    context.translate(CENTER, CENTER);

    const ringPath = new Path2D();
    ringPath.arc(0, 0, OUTER_RADIUS, 0, Math.PI * 2);
    ringPath.arc(0, 0, INNER_RADIUS, 0, Math.PI * 2, true);

    if (typeof context.createConicGradient === "function") {
      const gradient = context.createConicGradient(-Math.PI / 2, 0, 0);
      for (let index = 0; index < HUE_STOPS.length; index++) {
        gradient.addColorStop(
          index / (HUE_STOPS.length - 1),
          HUE_STOPS[index],
        );
      }
      context.fillStyle = gradient;
      context.fill(ringPath);
      return canvas;
    }

    // Fallback for engines without conic gradients: 360 one-degree wedges.
    for (let hue = 0; hue < 360; hue++) {
      const start = -Math.PI / 2 + (hue * Math.PI) / 180;
      const rgb = hsvToRgb(hue, 1, 1);
      context.fillStyle = `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
      context.beginPath();
      context.moveTo(0, 0);
      context.arc(0, 0, OUTER_RADIUS, start, start + Math.PI / 180 + 0.002);
      context.closePath();
      context.fill();
    }

    context.globalCompositeOperation = "destination-out";
    context.beginPath();
    context.arc(0, 0, INNER_RADIUS, 0, Math.PI * 2);
    context.fill();
    context.globalCompositeOperation = "source-over";

    return canvas;
  }

  function buildSquare(dpr: number, hue: number): OffscreenCanvas {
    const canvas = new OffscreenCanvas(
      Math.round(SQUARE_SIZE * dpr),
      Math.round(SQUARE_SIZE * dpr),
    );
    const context = canvas.getContext("2d");
    if (!context) return canvas;

    context.scale(dpr, dpr);

    const full = hsvToRgb(hue, 1, 1);
    context.fillStyle = `rgb(${full.r}, ${full.g}, ${full.b})`;
    context.fillRect(0, 0, SQUARE_SIZE, SQUARE_SIZE);

    const white = context.createLinearGradient(0, 0, SQUARE_SIZE, 0);
    white.addColorStop(0, "rgba(255, 255, 255, 1)");
    white.addColorStop(1, "rgba(255, 255, 255, 0)");
    context.fillStyle = white;
    context.fillRect(0, 0, SQUARE_SIZE, SQUARE_SIZE);

    const black = context.createLinearGradient(0, 0, 0, SQUARE_SIZE);
    black.addColorStop(0, "rgba(0, 0, 0, 0)");
    black.addColorStop(1, "rgba(0, 0, 0, 1)");
    context.fillStyle = black;
    context.fillRect(0, 0, SQUARE_SIZE, SQUARE_SIZE);

    return canvas;
  }

  function drawMarkers(context: CanvasRenderingContext2D): void {
    const angle = (color.h * Math.PI) / 180 - Math.PI / 2;
    const hueRadius = (OUTER_RADIUS + INNER_RADIUS) / 2;
    const hueX = CENTER + Math.cos(angle) * hueRadius;
    const hueY = CENTER + Math.sin(angle) * hueRadius;
    const svX = SQUARE_X + color.s * SQUARE_SIZE;
    const svY = SQUARE_Y + (1 - color.v) * SQUARE_SIZE;
    const hex = color.hex;

    context.beginPath();
    context.arc(hueX, hueY, 9, 0, Math.PI * 2);
    context.fillStyle = hex;
    context.fill();
    context.lineWidth = 3;
    context.strokeStyle = "#ffffff";
    context.stroke();

    context.beginPath();
    context.arc(hueX, hueY, 10.5, 0, Math.PI * 2);
    context.lineWidth = 1.25;
    context.strokeStyle = "rgba(0, 0, 0, 0.7)";
    context.stroke();

    context.beginPath();
    context.arc(svX, svY, 7, 0, Math.PI * 2);
    context.fillStyle = hex;
    context.fill();
    context.lineWidth = 2;
    context.strokeStyle = "#ffffff";
    context.stroke();

    context.beginPath();
    context.arc(svX, svY, 8.5, 0, Math.PI * 2);
    context.lineWidth = 1;
    context.strokeStyle = "rgba(0, 0, 0, 0.7)";
    context.stroke();
  }

  function draw(): void {
    const canvas = canvasElement;
    if (!canvas) return;

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const pixelSize = Math.round(SIZE * dpr);

    if (canvas.width !== pixelSize || canvas.height !== pixelSize) {
      canvas.width = pixelSize;
      canvas.height = pixelSize;
    }

    if (cacheDpr !== dpr) {
      cacheDpr = dpr;
      ringCache = buildRing(dpr);
      squareCache = null;
      squareHue = Number.NaN;
    }
    if (!ringCache) ringCache = buildRing(dpr);

    if (!squareCache || squareHue !== color.h) {
      squareHue = color.h;
      squareCache = buildSquare(dpr, color.h);
    }

    const context = canvas.getContext("2d");
    if (!context) return;

    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, pixelSize, pixelSize);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);

    context.drawImage(ringCache, 0, 0, SIZE, SIZE);
    context.drawImage(squareCache, SQUARE_X, SQUARE_Y, SQUARE_SIZE, SQUARE_SIZE);
    drawMarkers(context);
  }

  function updateFromPoint(x: number, y: number): void {
    if (mode === "hue") {
      color.setHue(hueFromPoint(x, y));
    } else if (mode === "sv") {
      color.setSV(
        (x - SQUARE_X) / SQUARE_SIZE,
        1 - (y - SQUARE_Y) / SQUARE_SIZE,
      );
    }
  }

  function begin(event: PointerEvent): void {
    if (event.button !== 0) return;

    const canvas = canvasElement;
    if (!canvas) return;

    const bounds = canvas.getBoundingClientRect();
    boundsLeft = bounds.left;
    boundsTop = bounds.top;
    boundsWidth = Math.max(1, bounds.width);
    boundsHeight = Math.max(1, bounds.height);

    const x = ((event.clientX - boundsLeft) / boundsWidth) * SIZE;
    const y = ((event.clientY - boundsTop) / boundsHeight) * SIZE;
    const distance = Math.hypot(x - CENTER, y - CENTER);

    if (distance >= INNER_RADIUS && distance <= OUTER_RADIUS) {
      mode = "hue";
    } else if (
      x >= SQUARE_X &&
      x <= SQUARE_X + SQUARE_SIZE &&
      y >= SQUARE_Y &&
      y <= SQUARE_Y + SQUARE_SIZE
    ) {
      mode = "sv";
    } else {
      return;
    }

    event.preventDefault();
    activePointerId = event.pointerId;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // The pointer may already be inactive.
    }

    updateFromPoint(x, y);
  }

  function move(event: PointerEvent): void {
    if (event.pointerId !== activePointerId) return;
    event.preventDefault();

    const x = ((event.clientX - boundsLeft) / boundsWidth) * SIZE;
    const y = ((event.clientY - boundsTop) / boundsHeight) * SIZE;
    updateFromPoint(x, y);
  }

  function end(event: PointerEvent): void {
    if (event.pointerId !== activePointerId) return;

    activePointerId = null;
    mode = null;
    if (canvasElement?.hasPointerCapture(event.pointerId)) {
      canvasElement.releasePointerCapture(event.pointerId);
    }
  }

  function preventContextMenu(event: MouseEvent): void {
    event.preventDefault();
  }

  $effect(() => {
    // Any color change redraws the markers; the trailing reads register the
    // dependencies even though draw() runs later inside the rAF callback.
    void color.h;
    void color.s;
    void color.v;
    void color.hex;
    canvasElement;
    scheduleDraw();
  });

  $effect(() => {
    const onResize = () => scheduleDraw();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (frameRequest !== 0) {
        cancelAnimationFrame(frameRequest);
        frameRequest = 0;
      }
    };
  });
</script>

<canvas
  class="wheel"
  bind:this={canvasElement}
  style={`width:${SIZE}px;height:${SIZE}px`}
  role="slider"
  tabindex="0"
  aria-label="Hue ring and saturation/brightness square"
  aria-valuemin="0"
  aria-valuemax="360"
  aria-valuenow={Math.round(color.h)}
  onpointerdown={begin}
  onpointermove={move}
  onpointerup={end}
  onpointercancel={end}
  onlostpointercapture={end}
  oncontextmenu={preventContextMenu}
></canvas>

<style>
  .wheel {
    display: block;
    margin: 0 auto;
    touch-action: none;
    user-select: none;
    cursor: crosshair;
  }
</style>
