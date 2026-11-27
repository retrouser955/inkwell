<script lang="ts">
  import type { ImageBackground } from "$lib/engine/export";

  interface Props {
    onExportPng: (background: ImageBackground) => Promise<string | null>;
    onExportJpg: (quality: number) => Promise<string | null>;
    onExportProject: () => Promise<string | null>;
    onNotice: (message: string) => void;
  }

  let {
    onExportPng,
    onExportJpg,
    onExportProject,
    onNotice,
  }: Props = $props();

  let menuOpen = $state(false);
  let dialog = $state<"none" | "png" | "jpg">("none");
  let pngBackground = $state<ImageBackground>("transparent");
  let jpgQuality = $state(0.9);
  let busy = $state(false);
  let anchor = $state<HTMLElement | null>(null);

  /** Moves a node to <body> so the top bar's backdrop-filter cannot clip it. */
  function portal(node: HTMLElement): { destroy: () => void } {
    document.body.appendChild(node);
    return {
      destroy() {
        node.remove();
      },
    };
  }

  $effect(() => {
    if (!menuOpen) return;

    const onPointerDown = (event: PointerEvent) => {
      if (
        anchor &&
        event.target instanceof Node &&
        anchor.contains(event.target)
      ) {
        return;
      }
      menuOpen = false;
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  });

  $effect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (busy) return;

      if (dialog !== "none") {
        dialog = "none";
        return;
      }
      if (menuOpen) menuOpen = false;
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  async function runExport(
    job: () => Promise<string | null>,
  ): Promise<void> {
    if (busy) return;

    busy = true;
    try {
      const destination = await job();
      menuOpen = false;
      dialog = "none";

      if (destination !== null) {
        onNotice(`Exported to ${destination}`);
      }
    } catch (error) {
      menuOpen = false;
      dialog = "none";
      onNotice(messageOf(error));
    } finally {
      busy = false;
    }
  }

  function closeDialog(): void {
    if (!busy) dialog = "none";
  }

  function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
</script>

<div class="export-anchor" bind:this={anchor}>
  <button
    type="button"
    class="text-button"
    aria-haspopup="menu"
    aria-expanded={menuOpen}
    title="Export"
    disabled={busy}
    onclick={() => {
      menuOpen = !menuOpen;
    }}
  >
    Export
  </button>

  {#if menuOpen}
    <div class="export-menu" role="menu">
      <button
        type="button"
        role="menuitem"
        onclick={() => {
          menuOpen = false;
          dialog = "png";
        }}
      >
        PNG image
      </button>
      <button
        type="button"
        role="menuitem"
        onclick={() => {
          menuOpen = false;
          dialog = "jpg";
        }}
      >
        JPG image
      </button>
      <button
        type="button"
        role="menuitem"
        onclick={() => void runExport(onExportProject)}
      >
        Project file (.inkwell)
      </button>
    </div>
  {/if}
</div>

{#if dialog !== "none"}
  <div
    class="dialog-scrim"
    role="presentation"
    use:portal
    onclick={(event) => {
      if (event.target === event.currentTarget) closeDialog();
    }}
  >
    <div class="dialog" role="dialog" aria-modal="true">
      {#if dialog === "png"}
        <h2>Export PNG</h2>
        <p class="hint">Full document size, visible layers only.</p>

        <div class="segmented" role="group" aria-label="Background">
          <button
            type="button"
            class:active={pngBackground === "transparent"}
            onclick={() => {
              pngBackground = "transparent";
            }}
          >
            Transparent
          </button>
          <button
            type="button"
            class:active={pngBackground === "white"}
            onclick={() => {
              pngBackground = "white";
            }}
          >
            White
          </button>
        </div>

        <div class="dialog-actions">
          <button type="button" disabled={busy} onclick={closeDialog}>
            Cancel
          </button>
          <button
            type="button"
            class="primary"
            disabled={busy}
            onclick={() => void runExport(() => onExportPng(pngBackground))}
          >
            {busy ? "Exporting…" : "Export"}
          </button>
        </div>
      {:else if dialog === "jpg"}
        <h2>Export JPG</h2>

        <label class="quality">
          <span class="quality-label">
            Quality
            <span class="quality-value">
              {Math.round(jpgQuality * 100)}%
            </span>
          </span>
          <input
            type="range"
            min="0.5"
            max="1"
            step="0.05"
            bind:value={jpgQuality}
          />
        </label>

        <p class="hint">JPG has no transparency; the background is white.</p>

        <div class="dialog-actions">
          <button type="button" disabled={busy} onclick={closeDialog}>
            Cancel
          </button>
          <button
            type="button"
            class="primary"
            disabled={busy}
            onclick={() => void runExport(() => onExportJpg(jpgQuality))}
          >
            {busy ? "Exporting…" : "Export"}
          </button>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .export-anchor {
    position: relative;
  }

  .text-button {
    height: 36px;
    padding: 0 14px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 9px;
    background: transparent;
    color: rgba(255, 255, 255, 0.78);
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
  }

  .text-button:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .text-button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .export-menu {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    z-index: 5;
    display: flex;
    flex-direction: column;
    min-width: 190px;
    padding: 6px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 12px;
    background-color: rgba(28, 28, 28, 0.98);
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
    pointer-events: auto;
  }

  .export-menu button {
    padding: 10px 11px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: #eeeeee;
    font-size: 13px;
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
  }

  .export-menu button:hover {
    background-color: rgba(255, 255, 255, 0.09);
  }

  .dialog-scrim {
    position: fixed;
    inset: 0;
    z-index: 6;
    display: grid;
    place-items: center;
    box-sizing: border-box;
    padding: 24px;
    background-color: rgba(0, 0, 0, 0.62);
    pointer-events: auto;
  }

  .dialog {
    box-sizing: border-box;
    width: min(400px, 100%);
    padding: 20px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 16px;
    background-color: #212121;
    color: #eeeeee;
    box-shadow: 0 24px 70px rgba(0, 0, 0, 0.6);
  }

  .dialog h2 {
    margin: 0 0 10px;
    font-size: 18px;
    font-weight: 650;
  }

  .hint {
    margin: 0;
    color: rgba(255, 255, 255, 0.55);
    font-size: 12px;
    line-height: 1.45;
  }

  .segmented {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-top: 16px;
  }

  .segmented button {
    padding: 11px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 9px;
    background: transparent;
    color: #dddddd;
    font-size: 12px;
    cursor: pointer;
    touch-action: manipulation;
  }

  .segmented button.active {
    border-color: #79a9ff;
    background-color: rgba(90, 130, 220, 0.18);
    color: #ffffff;
  }

  .quality {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 16px;
  }

  .quality-label {
    display: flex;
    justify-content: space-between;
    color: rgba(255, 255, 255, 0.65);
    font-size: 12px;
  }

  .quality-value {
    color: #ffffff;
    font-variant-numeric: tabular-nums;
  }

  .quality input {
    width: 100%;
    accent-color: #6d9df0;
    touch-action: manipulation;
  }

  .dialog-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 20px;
  }

  .dialog-actions button {
    padding: 9px 16px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 9px;
    background: transparent;
    color: #dddddd;
    font-size: 13px;
    cursor: pointer;
    touch-action: manipulation;
  }

  .dialog-actions button.primary {
    border-color: #79a9ff;
    background-color: #4a7cd8;
    color: #ffffff;
  }

  .dialog-actions button:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
