<script lang="ts">
  import type { ImportTarget } from "$lib/state/importChoice.svelte";

  interface Props {
    fileCount: number;
    onChoose: (target: ImportTarget, remember: boolean) => void;
    onCancel: () => void;
  }

  let { fileCount, onChoose, onCancel }: Props = $props();

  let remember = $state(false);

  const title = $derived(
    fileCount === 1 ? "Import image" : `Import ${fileCount} images`,
  );

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  }
</script>

<svelte:window onkeydown={onKeyDown} />

<div class="sheet-scrim" onclick={onCancel} aria-hidden="true"></div>

<div class="sheet" role="dialog" aria-modal="true" aria-label={title}>
  <p class="sheet-title">{title}</p>

  <button
    type="button"
    class="sheet-action"
    onclick={() => onChoose("layer", remember)}
  >
    As layer(s)
  </button>

  <button
    type="button"
    class="sheet-action"
    onclick={() => onChoose("reference", remember)}
  >
    As reference
  </button>

  <button
    type="button"
    class="remember"
    aria-pressed={remember}
    onclick={() => {
      remember = !remember;
    }}
  >
    <span class="checkbox" class:checked={remember} aria-hidden="true">
      {remember ? "✓" : ""}
    </span>
    <span>Remember my choice</span>
  </button>

  <button type="button" class="sheet-action cancel" onclick={onCancel}>
    Cancel
  </button>
</div>

<style>
  .sheet-scrim {
    position: fixed;
    inset: 0;
    z-index: 25;
    background-color: rgba(0, 0, 0, 0.35);
    pointer-events: auto;
  }

  .sheet {
    position: fixed;
    top: 50%;
    left: 50%;
    z-index: 26;
    display: grid;
    gap: 8px;
    box-sizing: border-box;
    width: 260px;
    max-width: calc(100vw - 24px);
    padding: 14px;
    transform: translate(-50%, -50%);
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 14px;
    background-color: rgba(28, 28, 28, 0.98);
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
    pointer-events: auto;
  }

  .sheet-title {
    margin: 2px 2px 6px;
    color: #e8e8e8;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.03em;
  }

  .sheet-action {
    min-height: 44px;
    padding: 0 12px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 10px;
    outline: none;
    background-color: rgba(255, 255, 255, 0.06);
    color: #f0f0f0;
    font-size: 13px;
    cursor: pointer;
    touch-action: manipulation;
  }

  .sheet-action:hover {
    background-color: rgba(255, 255, 255, 0.12);
  }

  .sheet-action:focus-visible {
    background-color: rgba(255, 255, 255, 0.16);
  }

  .cancel {
    border-color: transparent;
    background: transparent;
    color: rgba(255, 255, 255, 0.65);
  }

  .cancel:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .remember {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 8px;
    border: 0;
    border-radius: 10px;
    outline: none;
    background: transparent;
    color: rgba(255, 255, 255, 0.72);
    font-size: 12px;
    text-align: left;
    cursor: pointer;
    touch-action: manipulation;
  }

  .remember:hover {
    background-color: rgba(255, 255, 255, 0.07);
  }

  .checkbox {
    display: grid;
    place-items: center;
    flex: none;
    width: 18px;
    height: 18px;
    box-sizing: border-box;
    border: 1px solid rgba(255, 255, 255, 0.35);
    border-radius: 5px;
    color: #ffffff;
    font-size: 12px;
    line-height: 1;
  }

  .checkbox.checked {
    border-color: #7aa2ff;
    background-color: #7aa2ff;
  }
</style>
