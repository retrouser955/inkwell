<script lang="ts">
  import { tools } from "$lib/state/tools.svelte";
  import VerticalSlider from "./VerticalSlider.svelte";

  const formatSize = (value: number) => `${Math.round(value)} px`;
  const formatOpacity = (value: number) =>
    `${Math.round(value * 100)}%`;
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
</div>

<style>
  .slider-column {
    position: absolute;
    left: 8px;
    top: 50%;
    display: flex;
    flex-direction: column;
    gap: 20px;
    pointer-events: none;
    transform: translateY(-50%);
  }
</style>
