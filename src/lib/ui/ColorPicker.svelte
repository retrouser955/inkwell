<script lang="ts" module>
  interface Hsv {
    h: number;
    s: number;
    v: number;
  }

  function clamp01(input: number): number {
    return input < 0 ? 0 : input > 1 ? 1 : input;
  }

  function normalizeHex(input: string): string | null {
    const trimmed = input.trim().toLowerCase();
    const body = trimmed.startsWith("#")
      ? trimmed.slice(1)
      : trimmed;

    if (/^[0-9a-f]{3}$/.test(body)) {
      return `#${body[0]}${body[0]}${body[1]}${body[1]}${body[2]}${body[2]}`;
    }
    if (/^[0-9a-f]{6}$/.test(body)) {
      return `#${body}`;
    }
    return null;
  }

  function hexToHsv(hex: string): Hsv {
    const normalized = normalizeHex(hex) ?? "#000000";
    const red = parseInt(normalized.slice(1, 3), 16) / 255;
    const green = parseInt(normalized.slice(3, 5), 16) / 255;
    const blue = parseInt(normalized.slice(5, 7), 16) / 255;

    const maximum = Math.max(red, green, blue);
    const minimum = Math.min(red, green, blue);
    const delta = maximum - minimum;

    let hueValue = 0;
    if (delta > 0) {
      if (maximum === red) {
        hueValue = 60 * (((green - blue) / delta) % 6);
      } else if (maximum === green) {
        hueValue = 60 * ((blue - red) / delta + 2);
      } else {
        hueValue = 60 * ((red - green) / delta + 4);
      }
    }
    if (hueValue < 0) hueValue += 360;

    return {
      h: hueValue,
      s: maximum === 0 ? 0 : delta / maximum,
      v: maximum,
    };
  }

  function hsvToHex(
    hexHue: number,
    hexSaturation: number,
    hexValue: number,
  ): string {
    const wrappedHue = ((hexHue % 360) + 360) % 360;
    const clampedSaturation = clamp01(hexSaturation);
    const clampedValue = clamp01(hexValue);

    const chroma = clampedValue * clampedSaturation;
    const intermediate =
      chroma *
      (1 - Math.abs(((wrappedHue / 60) % 2) - 1));
    const match = clampedValue - chroma;

    let red = 0;
    let green = 0;
    let blue = 0;

    if (wrappedHue < 60) {
      red = chroma;
      green = intermediate;
    } else if (wrappedHue < 120) {
      red = intermediate;
      green = chroma;
    } else if (wrappedHue < 180) {
      green = chroma;
      blue = intermediate;
    } else if (wrappedHue < 240) {
      green = intermediate;
      blue = chroma;
    } else if (wrappedHue < 300) {
      red = intermediate;
      blue = chroma;
    } else {
      red = chroma;
      blue = intermediate;
    }

    return `#${toHexByte(red + match)}${toHexByte(green + match)}${toHexByte(blue + match)}`;
  }

  function toHexByte(channel: number): string {
    const byte = Math.round(clamp01(channel) * 255);
    return byte.toString(16).padStart(2, "0");
  }
</script>

<script lang="ts">
  import { tools } from "$lib/state/tools.svelte";

  const initial = hexToHsv(tools.color);
  let hue = $state(initial.h);
  let saturation = $state(initial.s);
  let value = $state(initial.v);
  let hexText = $state(tools.color);

  let squareElement = $state<HTMLDivElement | null>(null);
  let activePointerId: number | null = null;
  let squareLeft = 0;
  let squareTop = 0;
  let squareWidth = 1;
  let squareHeight = 1;

  let lastPickerColor = tools.color;

  $effect(() => {
    const color = tools.color;
    if (color === lastPickerColor) return;

    lastPickerColor = color;
    const hsv = hexToHsv(color);
    hue = hsv.h;
    saturation = hsv.s;
    value = hsv.v;
    hexText = color;
  });

  let squareColor = $derived(`hsl(${hue}, 100%, 50%)`);
  let markerX = $derived(saturation * 100);
  let markerY = $derived((1 - value) * 100);

  function updateColorFromHsv(): void {
    const hex = hsvToHex(hue, saturation, value);
    lastPickerColor = hex;
    hexText = hex;
    tools.color = hex;
  }

  function onHueInput(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    hue = Number(input.value);
    updateColorFromHsv();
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
    saturation = clamp01((clientX - squareLeft) / squareWidth);
    value = clamp01(1 - (clientY - squareTop) / squareHeight);
    updateColorFromHsv();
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
    saturation = clamp01(saturation + saturationDelta);
    value = clamp01(value + valueDelta);
    updateColorFromHsv();
  }

  function onHexInput(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    hexText = input.value;

    const normalized = normalizeHex(hexText);
    if (!normalized) return;

    const hsv = hexToHsv(normalized);
    hue = hsv.h;
    saturation = hsv.s;
    value = hsv.v;
    lastPickerColor = normalized;
    tools.color = normalized;
  }

  function onHexBlur(): void {
    hexText = tools.color;
  }

  function onHexKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Enter") return;
    event.preventDefault();

    const normalized = normalizeHex(hexText);
    if (normalized) {
      const hsv = hexToHsv(normalized);
      hue = hsv.h;
      saturation = hsv.s;
      value = hsv.v;
      hexText = normalized;
      lastPickerColor = normalized;
      tools.color = normalized;
    } else {
      hexText = tools.color;
    }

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
    aria-valuenow={Math.round(value * 100)}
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
    value={hue}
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

