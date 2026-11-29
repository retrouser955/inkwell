<script lang="ts">
  import ColorWheel from "./ColorWheel.svelte";
  import {
    MAX_SAVED_SWATCHES,
    color,
    recentColors,
  } from "$lib/state/color.svelte";

  const previousHex = color.hex;

  let hexText = $state(color.hex);
  let removing = $state(false);

  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  let pressHex = "";
  let pressFired = false;

  let pureHue = $derived(`hsl(${color.h}, 100%, 50%)`);

  $effect(() => {
    hexText = color.hex;
  });

  $effect(() => {
    return () => cancelPress();
  });

  function restorePrevious(): void {
    color.setHex(previousHex);
  }

  function onHueInput(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    color.setHue(Number(input.value));
  }

  function onSaturationInput(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    color.setSV(Number(input.value) / 100, color.v);
  }

  function onBrightnessInput(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    color.setSV(color.s, Number(input.value) / 100);
  }

  function applyHex(): void {
    color.setHex(hexText);
    hexText = color.hex;
  }

  function onHexInput(event: Event): void {
    hexText = (event.currentTarget as HTMLInputElement).value;
  }

  function onHexKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Enter") return;
    event.preventDefault();
    applyHex();
    (event.currentTarget as HTMLInputElement).blur();
  }

  function cancelPress(): void {
    if (pressTimer !== null) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
    pressHex = "";
    pressFired = false;
  }

  function beginPress(event: PointerEvent, hex: string): void {
    if (event.button !== 0) return;
    cancelPress();

    pressHex = hex;
    pressTimer = setTimeout(() => {
      pressTimer = null;
      pressFired = true;
      recentColors.removeSaved(hex);
    }, 500);
  }

  function activateSaved(hex: string): void {
    if (removing) {
      recentColors.removeSaved(hex);
    } else {
      color.setHex(hex);
    }
  }

  function finishPress(hex: string): void {
    if (pressHex !== hex) return;

    const fired = pressFired;
    cancelPress();
    if (fired) return;

    activateSaved(hex);
  }

  function addSaved(): void {
    recentColors.saveCurrent(color.hex);
  }

  function onSavedClick(event: MouseEvent, hex: string): void {
    // Pointer presses are handled on pointerup so long-press removal works.
    if (event.detail !== 0) return;
    activateSaved(hex);
  }
</script>

<div class="color-panel">
  <ColorWheel />

  <div class="swatch-pair">
    <div class="pair-item">
      <span
        class="pair-swatch"
        style={`background-color:${color.hex}`}
      ></span>
      <span class="pair-label">Current</span>
    </div>
    <button
      type="button"
      class="pair-item pair-button"
      title="Restore previous color"
      onclick={restorePrevious}
    >
      <span
        class="pair-swatch"
        style={`background-color:${previousHex}`}
      ></span>
      <span class="pair-label">Previous</span>
    </button>
  </div>

  <div class="sliders">
    <div class="slider-row">
      <span class="slider-label">H</span>
      <input
        class="slider"
        type="range"
        min="0"
        max="360"
        step="1"
        value={color.h}
        style={`--track:linear-gradient(to right,#ff0000,#ffff00,#00ff00,#00ffff,#0000ff,#ff00ff,#ff0000)`}
        oninput={onHueInput}
        aria-label="Hue"
      />
      <span class="slider-value">{Math.round(color.h)}</span>
    </div>

    <div class="slider-row">
      <span class="slider-label">S</span>
      <input
        class="slider"
        type="range"
        min="0"
        max="100"
        step="1"
        value={color.s * 100}
        style={`--track:linear-gradient(to right,#8a8a8a,${pureHue})`}
        oninput={onSaturationInput}
        aria-label="Saturation"
      />
      <span class="slider-value">{Math.round(color.s * 100)}</span>
    </div>

    <div class="slider-row">
      <span class="slider-label">B</span>
      <input
        class="slider"
        type="range"
        min="0"
        max="100"
        step="1"
        value={color.v * 100}
        style={`--track:linear-gradient(to right,#000000,${pureHue})`}
        oninput={onBrightnessInput}
        aria-label="Brightness"
      />
      <span class="slider-value">{Math.round(color.v * 100)}</span>
    </div>
  </div>

  <input
    class="hex"
    type="text"
    value={hexText}
    maxlength="7"
    spellcheck="false"
    autocomplete="off"
    oninput={onHexInput}
    onblur={applyHex}
    onkeydown={onHexKeyDown}
    aria-label="Hex color"
  />

  <div class="section">
    <span class="section-title">Recent</span>
    {#if recentColors.recents.length > 0}
      <div class="swatch-grid">
        {#each recentColors.recents as hex (hex)}
          <button
            type="button"
            class="swatch"
            style={`background-color:${hex}`}
            title={hex}
            aria-label={`Use ${hex}`}
            onclick={() => color.setHex(hex)}
          ></button>
        {/each}
      </div>
    {:else}
      <span class="empty">No recent colors yet</span>
    {/if}
  </div>

  <div class="section">
    <div class="section-head">
      <span class="section-title">Saved</span>
      <button
        type="button"
        class="mini-button"
        class:active={removing}
        title={removing ? "Stop removing swatches" : "Remove swatches"}
        onclick={() => {
          cancelPress();
          removing = !removing;
        }}
      >
        {removing ? "Done" : "Edit"}
      </button>
    </div>

    <div class="swatch-grid">
      {#each recentColors.saved as hex (hex)}
        <button
          type="button"
          class="swatch"
          class:removing
          style={`background-color:${hex}`}
          title={removing ? `Remove ${hex}` : hex}
          aria-label={removing ? `Remove ${hex}` : `Use ${hex}`}
          onpointerdown={(event) => beginPress(event, hex)}
          onpointerup={() => finishPress(hex)}
          onpointercancel={cancelPress}
          onpointerleave={cancelPress}
          onclick={(event) => onSavedClick(event, hex)}
        ></button>
      {/each}

      <button
        type="button"
        class="swatch add"
        title="Save current color"
        aria-label="Save current color"
        disabled={recentColors.saved.length >= MAX_SAVED_SWATCHES}
        onclick={addSaved}
      >
        +
      </button>
    </div>

    {#if recentColors.saved.length === 0}
      <span class="empty">Tap + to save the current color</span>
    {/if}
  </div>
</div>

<style>
  .color-panel {
    display: grid;
    gap: 12px;
    pointer-events: auto;
  }

  .swatch-pair {
    display: flex;
    gap: 10px;
  }

  .pair-item {
    display: grid;
    justify-items: center;
    gap: 4px;
  }

  .pair-button {
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
  }

  .pair-swatch {
    width: 44px;
    height: 32px;
    border: 1px solid rgba(255, 255, 255, 0.28);
    border-radius: 8px;
    box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.35);
  }

  .pair-label {
    color: rgba(255, 255, 255, 0.55);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .sliders {
    display: grid;
    gap: 2px;
  }

  .slider-row {
    display: grid;
    grid-template-columns: 14px 1fr 32px;
    align-items: center;
    gap: 8px;
  }

  .slider-label {
    color: rgba(255, 255, 255, 0.65);
    font-size: 11px;
  }

  .slider-value {
    color: rgba(255, 255, 255, 0.55);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }

  .slider {
    width: 100%;
    height: 44px;
    margin: 0;
    padding: 0;
    appearance: none;
    background: transparent;
    cursor: pointer;
    touch-action: none;
  }

  .slider::-webkit-slider-runnable-track {
    height: 10px;
    border: 1px solid rgba(0, 0, 0, 0.4);
    border-radius: 999px;
    background: var(--track, rgba(255, 255, 255, 0.2));
  }

  .slider::-moz-range-track {
    height: 10px;
    border: 1px solid rgba(0, 0, 0, 0.4);
    border-radius: 999px;
    background: var(--track, rgba(255, 255, 255, 0.2));
  }

  .slider::-webkit-slider-thumb {
    width: 20px;
    height: 20px;
    margin-top: -6px;
    border: 2px solid rgba(255, 255, 255, 0.95);
    border-radius: 50%;
    background: #1b1b1b;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6);
    appearance: none;
  }

  .slider::-moz-range-thumb {
    width: 18px;
    height: 18px;
    border: 2px solid rgba(255, 255, 255, 0.95);
    border-radius: 50%;
    background: #1b1b1b;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6);
  }

  .hex {
    width: 100%;
    box-sizing: border-box;
    height: 36px;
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

  .section {
    display: grid;
    gap: 6px;
  }

  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .section-title {
    color: rgba(255, 255, 255, 0.55);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .mini-button {
    height: 24px;
    padding: 0 8px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 6px;
    background: transparent;
    color: rgba(255, 255, 255, 0.65);
    font-size: 10px;
    cursor: pointer;
  }

  .mini-button.active {
    border-color: rgba(255, 130, 130, 0.65);
    background-color: rgba(255, 100, 100, 0.16);
    color: #ffb4b4;
  }

  .swatch-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .swatch {
    position: relative;
    width: 36px;
    height: 36px;
    padding: 0;
    border: 1px solid rgba(255, 255, 255, 0.28);
    border-radius: 8px;
    box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.3);
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
  }

  .swatch.removing {
    border-color: rgba(255, 130, 130, 0.9);
    box-shadow: 0 0 0 2px rgba(255, 100, 100, 0.55);
  }

  .swatch.removing::after {
    content: "\00d7";
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    color: #ffffff;
    font-size: 20px;
    font-weight: 700;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
  }

  .swatch.add {
    display: grid;
    place-items: center;
    border-style: dashed;
    border-color: rgba(255, 255, 255, 0.3);
    background: transparent;
    color: rgba(255, 255, 255, 0.7);
    font-size: 20px;
    line-height: 1;
  }

  .swatch.add:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .swatch.add:disabled {
    opacity: 0.3;
    cursor: default;
  }

  .empty {
    color: rgba(255, 255, 255, 0.35);
    font-size: 11px;
  }
</style>
