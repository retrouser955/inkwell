<script lang="ts">
  import { tools } from "$lib/state/tools.svelte";
  import VerticalSlider from "./VerticalSlider.svelte";

  const formatSize = (value: number) => `${Math.round(value)} px`;
  const formatOpacity = (value: number) =>
    `${Math.round(value * 100)}%`;
  const formatStabilization = (value: number) =>
    `${Math.round(value * 100)}%`;

  function setStabilizerMode(event: Event): void {
    const select = event.currentTarget;
    if (!(select instanceof HTMLSelectElement)) return;

    const mode = select.value;
    if (
      mode === "off" ||
      mode === "smooth" ||
      mode === "average" ||
      mode === "rope"
    ) {
      tools.stabilizationMode = mode;
    }
  }
</script>

<div class="slider-column">
  <VerticalSlider
    bind:value={tools.size}
    min={1}
    max={256}
    step={1}
    label="Size"
    format={formatSize}
  />
  <VerticalSlider
    bind:value={tools.opacity}
    min={0}
    max={1}
    step={0.01}
    label="Opacity"
    format={formatOpacity}
  />
  <VerticalSlider
    bind:value={tools.stabilizationAmount}
    min={0}
    max={1}
    step={0.01}
    label="Stab"
    format={formatStabilization}
  />
  <div class="stab-mode">
    <span class="stab-label">Mode</span>
    <select
      value={tools.stabilizationMode}
      onchange={setStabilizerMode}
      aria-label="Stabilizer mode"
    >
      <option value="off">Off</option>
      <option value="smooth">Smooth</option>
      <option value="average">Average</option>
      <option value="rope">Rope</option>
    </select>
  </div>
</div>

<style>
  .slider-column {
    position: absolute;
    left: 8px;
    top: 50%;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    pointer-events: none;
    transform: translateY(-50%);
  }

  .stab-mode {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    pointer-events: auto;
  }

  .stab-label {
    color: rgba(255, 255, 255, 0.55);
    font-size: 9px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .stab-mode select {
    width: 58px;
    padding: 2px 1px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 4px;
    background-color: rgba(20, 20, 20, 0.75);
    color: #e6e6e6;
    font-size: 9px;
    outline: none;
  }
</style>
