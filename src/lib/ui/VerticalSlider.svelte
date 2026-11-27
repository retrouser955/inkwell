<script lang="ts">
  interface Props {
    value: number;
    min: number;
    max: number;
    step: number;
    label: string;
    format: (value: number) => string;
  }

  let {
    value = $bindable(0),
    min,
    max,
    step,
    label,
    format,
  }: Props = $props();

  const HIT_HEIGHT = 184;
  const TRACK_PADDING = 10;
  const TRACK_HEIGHT = HIT_HEIGHT - TRACK_PADDING * 2;

  let hitElement = $state<HTMLDivElement | null>(null);
  let dragging = $state(false);
  let activePointerId: number | null = null;
  let hitTop = 0;
  let hitHeight = HIT_HEIGHT;

  let fraction = $derived(clamp01((value - min) / (max - min)));
  let thumbBottom = $derived(
    TRACK_PADDING + fraction * TRACK_HEIGHT,
  );

  function clamp01(input: number): number {
    return input < 0 ? 0 : input > 1 ? 1 : input;
  }

  function quantize(input: number): number {
    const clamped = Math.min(max, Math.max(min, input));
    const stepped =
      Math.round((clamped - min) / step) * step + min;
    return Math.min(max, Math.max(min, stepped));
  }

  function setFromClientY(clientY: number): void {
    const usableHeight = Math.max(1, hitHeight - TRACK_PADDING * 2);
    const position = 1 - (clientY - hitTop - TRACK_PADDING) / usableHeight;
    value = quantize(min + clamp01(position) * (max - min));
  }

  function beginDrag(event: PointerEvent): void {
    if (!hitElement) return;

    event.preventDefault();
    activePointerId = event.pointerId;
    dragging = true;

    const bounds = hitElement.getBoundingClientRect();
    hitTop = bounds.top;
    hitHeight = bounds.height;

    try {
      hitElement.setPointerCapture(event.pointerId);
    } catch {
      // The pointer may already be inactive.
    }

    setFromClientY(event.clientY);
  }

  function moveDrag(event: PointerEvent): void {
    if (!dragging || event.pointerId !== activePointerId) return;
    event.preventDefault();
    setFromClientY(event.clientY);
  }

  function endDrag(event: PointerEvent): void {
    if (event.pointerId !== activePointerId) return;

    dragging = false;
    activePointerId = null;

    if (hitElement?.hasPointerCapture(event.pointerId)) {
      hitElement.releasePointerCapture(event.pointerId);
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    let delta = 0;
    if (event.key === "ArrowUp" || event.key === "ArrowRight") {
      delta = step;
    } else if (event.key === "ArrowDown" || event.key === "ArrowLeft") {
      delta = -step;
    } else if (event.key === "PageUp") {
      delta = step * 10;
    } else if (event.key === "PageDown") {
      delta = -step * 10;
    } else {
      return;
    }

    event.preventDefault();
    value = quantize(value + delta);
  }
</script>

<div class="slider">
  <span class="slider-label">{label}</span>

  <div
    class="hit"
    bind:this={hitElement}
    role="slider"
    tabindex="0"
    aria-label={label}
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={value}
    onpointerdown={beginDrag}
    onpointermove={moveDrag}
    onpointerup={endDrag}
    onpointercancel={endDrag}
    onlostpointercapture={endDrag}
    onkeydown={onKeyDown}
  >
    <div class="rail"></div>
    <div
      class="fill"
      style={`height:${fraction * TRACK_HEIGHT}px`}
    ></div>
    <div
      class="thumb"
      style={`bottom:${thumbBottom}px`}
    ></div>

    {#if dragging}
      <div
        class="bubble"
        style={`bottom:${thumbBottom}px`}
      >{format(value)}</div>
    {/if}
  </div>
</div>

<style>
  .slider {
    width: 44px;
    display: flex;
    flex-direction: column;
    align-items: center;
    pointer-events: none;
  }

  .slider-label {
    margin-bottom: 4px;
    color: rgba(255, 255, 255, 0.55);
    font-size: 9px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .hit {
    position: relative;
    width: 44px;
    height: 184px;
    border-radius: 22px;
    outline: none;
    cursor: pointer;
    pointer-events: auto;
    touch-action: none;
    user-select: none;
  }

  .hit:focus-visible {
    background-color: rgba(255, 255, 255, 0.06);
  }

  .rail,
  .fill {
    position: absolute;
    left: 50%;
    width: 4px;
    margin-left: -2px;
    border-radius: 2px;
  }

  .rail {
    top: 10px;
    bottom: 10px;
    background-color: rgba(255, 255, 255, 0.18);
  }

  .fill {
    bottom: 10px;
    background-color: rgba(255, 255, 255, 0.65);
  }

  .thumb {
    position: absolute;
    left: 50%;
    width: 20px;
    height: 20px;
    margin-left: -10px;
    border-radius: 50%;
    background-color: #f2f2f2;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
    transform: translateY(50%);
  }

  .bubble {
    position: absolute;
    left: 48px;
    padding: 3px 7px;
    border-radius: 6px;
    background-color: rgba(0, 0, 0, 0.85);
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
    color: #ffffff;
    font-size: 11px;
    white-space: nowrap;
    pointer-events: none;
    transform: translateY(50%);
  }
</style>
