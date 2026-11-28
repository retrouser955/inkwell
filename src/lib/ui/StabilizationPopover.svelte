<script lang="ts">
  import { tools } from "$lib/state/tools.svelte";
  import type { StabilizerMode } from "$lib/engine/stabilizer";

  const MODES: Array<{ value: StabilizerMode; label: string }> = [
    { value: "off", label: "Off" },
    { value: "smooth", label: "Smooth" },
    { value: "average", label: "Average" },
    { value: "rope", label: "Rope" },
  ];

  const settings = $derived(tools.stabilization);
  const percent = $derived(Math.round(settings.amount * 100));
  const usingDefault = $derived(tools.stabilizationOverride === null);

  let trackElement = $state<HTMLDivElement | null>(null);
  let dragging = $state(false);
  let activePointerId: number | null = null;
  let trackLeft = 0;
  let trackWidth = 1;

  function setAmount(value: number): void {
    tools.setStabilization({ amount: value });
  }

  function amountFromClientX(clientX: number): number {
    const fraction = (clientX - trackLeft) / trackWidth;
    return fraction < 0 ? 0 : fraction > 1 ? 1 : fraction;
  }

  function beginDrag(event: PointerEvent): void {
    const track = trackElement;
    if (!track) return;

    event.preventDefault();
    const bounds = track.getBoundingClientRect();
    trackLeft = bounds.left;
    trackWidth = Math.max(1, bounds.width);
    activePointerId = event.pointerId;
    dragging = true;

    try {
      track.setPointerCapture(event.pointerId);
    } catch {
      // The pointer may already be gone.
    }

    setAmount(amountFromClientX(event.clientX));
  }

  function moveDrag(event: PointerEvent): void {
    if (!dragging || event.pointerId !== activePointerId) return;
    event.preventDefault();
    setAmount(amountFromClientX(event.clientX));
  }

  function endDrag(event: PointerEvent): void {
    if (event.pointerId !== activePointerId) return;

    dragging = false;
    activePointerId = null;

    if (trackElement?.hasPointerCapture(event.pointerId)) {
      trackElement.releasePointerCapture(event.pointerId);
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    let next: number | null = null;

    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      next = settings.amount + 0.05;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      next = settings.amount - 0.05;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = 1;
    }

    if (next === null) return;

    event.preventDefault();
    setAmount(next < 0 ? 0 : next > 1 ? 1 : next);
  }
</script>

<div class="stabilization" role="dialog" aria-label="Stabilization">
  <div class="title-row">
    <span class="title">Stabilization</span>
    <span class="readout">{percent}%</span>
  </div>

  <div class="segmented" role="group" aria-label="Stabilizer mode">
    {#each MODES as mode (mode.value)}
      <button
        type="button"
        class:active={settings.mode === mode.value}
        aria-pressed={settings.mode === mode.value}
        onclick={() => tools.setStabilization({ mode: mode.value })}
      >
        {mode.label}
      </button>
    {/each}
  </div>

  <div class="row">
    <span>Amount</span>
    <span class="value">{percent}%</span>
  </div>

  <div
    class="amount-hit"
    bind:this={trackElement}
    role="slider"
    tabindex="0"
    aria-label="Stabilization amount"
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={percent}
    onpointerdown={beginDrag}
    onpointermove={moveDrag}
    onpointerup={endDrag}
    onpointercancel={endDrag}
    onlostpointercapture={endDrag}
    onkeydown={onKeyDown}
  >
    <div class="rail"></div>
    <div class="fill" style={`width:${percent}%`}></div>
    <div class="thumb" style={`left:${percent}%`}></div>
  </div>

  <button
    type="button"
    class="toggle"
    role="switch"
    aria-checked={settings.catchUp}
    onclick={() => tools.setStabilization({ catchUp: !settings.catchUp })}
  >
    <span>Catch up at stroke end</span>
    <span class="switch" class:on={settings.catchUp}>
      <span class="knob"></span>
    </span>
  </button>

  <button
    type="button"
    class="toggle"
    role="switch"
    aria-checked={tools.showRope}
    onclick={() => tools.setShowRope(!tools.showRope)}
  >
    <span>Show rope</span>
    <span class="switch" class:on={tools.showRope}>
      <span class="knob"></span>
    </span>
  </button>

  <button
    type="button"
    class="reset"
    disabled={usingDefault}
    onclick={() => tools.resetStabilization()}
  >
    Reset to brush default
  </button>
</div>

<style>
  .stabilization {
    box-sizing: border-box;
    width: 280px;
    padding: 14px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 14px;
    background-color: rgba(24, 24, 24, 0.96);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
    color: #e6e6e6;
    pointer-events: auto;
    user-select: none;
  }

  .title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }

  .title {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  .readout,
  .value {
    color: rgba(255, 255, 255, 0.65);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }

  .segmented {
    display: flex;
    gap: 2px;
    padding: 2px;
    border-radius: 10px;
    background-color: rgba(255, 255, 255, 0.07);
  }

  .segmented button {
    flex: 1;
    height: 34px;
    padding: 0 4px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: rgba(255, 255, 255, 0.7);
    font-size: 11px;
    cursor: pointer;
    touch-action: manipulation;
  }

  .segmented button:hover {
    background-color: rgba(255, 255, 255, 0.07);
  }

  .segmented button.active {
    background-color: rgba(255, 255, 255, 0.2);
    color: #ffffff;
  }

  .row {
    display: flex;
    justify-content: space-between;
    margin: 12px 0 4px;
    font-size: 11px;
    color: rgba(255, 255, 255, 0.75);
  }

  .amount-hit {
    position: relative;
    height: 44px;
    cursor: pointer;
    outline: none;
    touch-action: none;
  }

  .amount-hit:focus-visible {
    background-color: rgba(255, 255, 255, 0.05);
    border-radius: 8px;
  }

  .rail,
  .fill {
    position: absolute;
    top: 50%;
    left: 0;
    height: 4px;
    margin-top: -2px;
    border-radius: 2px;
  }

  .rail {
    right: 0;
    background-color: rgba(255, 255, 255, 0.18);
  }

  .fill {
    background-color: rgba(255, 255, 255, 0.65);
  }

  .thumb {
    position: absolute;
    top: 50%;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background-color: #f2f2f2;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
    transform: translate(-50%, -50%);
  }

  .toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    height: 44px;
    margin-top: 4px;
    padding: 0;
    border: 0;
    background: transparent;
    color: rgba(255, 255, 255, 0.82);
    font-size: 12px;
    text-align: left;
    cursor: pointer;
    touch-action: manipulation;
  }

  .switch {
    position: relative;
    display: inline-block;
    width: 34px;
    height: 20px;
    border-radius: 10px;
    background-color: rgba(255, 255, 255, 0.16);
    transition: background-color 120ms ease;
  }

  .switch.on {
    background-color: #6fb6ff;
  }

  .knob {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background-color: #f5f5f5;
    transition: transform 120ms ease;
  }

  .switch.on .knob {
    transform: translateX(14px);
  }

  .reset {
    width: 100%;
    height: 40px;
    margin-top: 10px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 9px;
    background: transparent;
    color: rgba(255, 255, 255, 0.78);
    font-size: 12px;
    cursor: pointer;
    touch-action: manipulation;
  }

  .reset:hover:not(:disabled) {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .reset:disabled {
    opacity: 0.4;
    cursor: default;
  }
</style>
