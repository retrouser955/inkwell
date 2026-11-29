<script lang="ts">
  import { color } from "$lib/state/color.svelte";

  let hexText = $state(color.hex);
  let lastAppliedHex = color.hex;

  let squareElement = $state<HTMLDivElement | null>(null);
  let activePointerId: number | null = null;
  let squareLeft = 0;
  let squareTop = 0;
  let squareWidth = 1;
  let squareHeight = 1;

  // External color changes (eyedropper, palette) refresh the text field; text
  // typed here is not rewritten until it parses to a different color.
  $effect(() => {
    const hex = color.hex;
    if (hex === lastAppliedHex) return;
    lastAppliedHex = hex;
    hexText = hex;
  });

  let squareColor = $derived(`hsl(${color.h}, 100%, 50%)`);
  let markerX = $derived(color.s * 100);
  let markerY = $derived((1 - color.v) * 100);

  function onHueInput(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    color.setHue(Number(input.value));
  }

  function beginSquare(event: PointerEvent): void {
    if (!squareElement) return;

    event.preventDefault();
    activePointerId = event.pointerId;

    const bounds = squareElement.getBoundingClientRect();
    squareLeft = bounds.left;
    squareTop = bounds.top;
    squareWidth = Math.max(1, bounds.width);
    squareHeight = Math.max(1, bounds.height);

    try {
      squareElement.setPointerCapture(event.pointerId);
    } catch {
      // The pointer may already be inactive.
    }

    updateSquare(event.clientX, event.clientY);
  }

  function moveSquare(event: PointerEvent): void {
    if (event.pointerId !== activePointerId) return;
    event.preventDefault();
    updateSquare(event.clientX, event.clientY);
  }

  function endSquare(event: PointerEvent): void {
    if (event.pointerId !== activePointerId) return;

    activePointerId = null;
    if (squareElement?.hasPointerCapture(event.pointerId)) {
      squareElement.releasePointerCapture(event.pointerId);
    }
  }

  function updateSquare(clientX: number, clientY: number): void {
    const saturation = (clientX - squareLeft) / squareWidth;
    const value = 1 - (clientY - squareTop) / squareHeight;
    color.setSV(saturation, value);
  }

  function onSquareKeyDown(event: KeyboardEvent): void {
    let saturationDelta = 0;
    let valueDelta = 0;

    if (event.key === "ArrowLeft") {
      saturationDelta = -0.02;
    } else if (event.key === "ArrowRight") {
      saturationDelta = 0.02;
    } else if (event.key === "ArrowUp") {
      valueDelta = 0.02;
    } else if (event.key === "ArrowDown") {
      valueDelta = -0.02;
    } else {
      return;
    }

    event.preventDefault();
    color.setSV(color.s + saturationDelta, color.v + valueDelta);
  }

  function onHexInput(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    hexText = input.value;

    if (color.setHex(hexText)) {
      lastAppliedHex = color.hex;
    }
  }

  function onHexBlur(): void {
    hexText = color.hex;
    lastAppliedHex = color.hex;
  }

  function onHexKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Enter") return;
    event.preventDefault();

    color.setHex(hexText);
    hexText = color.hex;
    lastAppliedHex = color.hex;
    (event.currentTarget as HTMLInputElement).blur();
  }
</script>

<div class="color-picker">
  <div
    class="sv-square"
    bind:this={squareElement}
    style={`background-color:${squareColor}`}
    role="slider"
    tabindex="0"
    aria-label="Saturation and brightness"
    aria-valuemin="0"
    aria-valuemax="100"
    aria-valuenow={Math.round(color.v * 100)}
    onpointerdown={beginSquare}
    onpointermove={moveSquare}
    onpointerup={endSquare}
    onpointercancel={endSquare}
    onlostpointercapture={endSquare}
    onkeydown={onSquareKeyDown}
  >
    <div class="sv-white"></div>
    <div class="sv-black"></div>
    <div
      class="sv-marker"
      style={`left:${markerX}%; top:${markerY}%`}
    ></div>
  </div>

  <input
    class="hue"
    type="range"
    min="0"
    max="360"
    step="1"
    value={color.h}
    oninput={onHueInput}
    aria-label="Hue"
  />

  <input
    class="hex"
    type="text"
    value={hexText}
    maxlength="7"
    spellcheck="false"
    autocomplete="off"
    oninput={onHexInput}
    onblur={onHexBlur}
    onkeydown={onHexKeyDown}
    aria-label="Hex color"
  />
</div>

<style>
  .color-picker {
    display: grid;
    gap: 10px;
  }

  .sv-square {
    position: relative;
    width: 100%;
    aspect-ratio: 4 / 3;
    border-radius: 8px;
    overflow: hidden;
    cursor: crosshair;
    touch-action: none;
    user-select: none;
  }

  .sv-white,
  .sv-black {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .sv-white {
    background: linear-gradient(
      to right,
      #ffffff,
      rgba(255, 255, 255, 0)
    );
  }

  .sv-black {
    background: linear-gradient(
      to top,
      #000000,
      rgba(0, 0, 0, 0)
    );
  }

  .sv-marker {
    position: absolute;
    width: 12px;
    height: 12px;
    border: 2px solid #ffffff;
    border-radius: 50%;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
    pointer-events: none;
    transform: translate(-50%, -50%);
  }

  .hue {
    width: 100%;
    height: 16px;
    margin: 0;
    border: 0;
    border-radius: 8px;
    outline: none;
    background: linear-gradient(
      to right,
      #ff0000,
      #ffff00,
      #00ff00,
      #00ffff,
      #0000ff,
      #ff00ff,
      #ff0000
    );
    appearance: none;
    cursor: pointer;
  }

  .hue::-webkit-slider-thumb {
    width: 20px;
    height: 20px;
    border: 2px solid rgba(255, 255, 255, 0.9);
    border-radius: 50%;
    background: transparent;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
    appearance: none;
  }

  .hue::-moz-range-thumb {
    width: 18px;
    height: 18px;
    border: 2px solid rgba(255, 255, 255, 0.9);
    border-radius: 50%;
    background: transparent;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
  }

  .hex {
    width: 100%;
    box-sizing: border-box;
    padding: 6px 8px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 6px;
    outline: none;
    background-color: rgba(255, 255, 255, 0.08);
    color: #eeeeee;
    font: inherit;
    font-size: 12px;
    letter-spacing: 0.04em;
  }

  .hex:focus {
    border-color: rgba(120, 165, 230, 0.8);
  }
</style>
