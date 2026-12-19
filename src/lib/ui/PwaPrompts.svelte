<script lang="ts">
  import { onMount } from "svelte";
  import { registerSW } from "virtual:pwa-register";
  import { isTauri } from "$lib/storage/platform";

  interface BeforeInstallPromptEvent extends Event {
    prompt(): Promise<void>;
    readonly userChoice: Promise<{
      outcome: "accepted" | "dismissed";
      platform: string;
    }>;
  }

  const INSTALL_DISMISSED_KEY = "inkwell.pwaInstallDismissed";
  const OFFLINE_READY_MS = 5000;

  let needRefresh = $state(false);
  let offlineReady = $state(false);
  let installPrompt = $state<BeforeInstallPromptEvent | null>(null);
  let updateServiceWorker: ((reloadPage?: boolean) => Promise<void>) | null =
    null;
  let offlineTimer: ReturnType<typeof setTimeout> | null = null;

  const showInstall = $derived(!needRefresh && installPrompt !== null);
  const showOffline = $derived(
    !needRefresh && !showInstall && offlineReady,
  );

  function dismissOffline() {
    offlineReady = false;
    if (offlineTimer !== null) {
      clearTimeout(offlineTimer);
      offlineTimer = null;
    }
  }

  async function applyUpdate() {
    needRefresh = false;
    dismissOffline();
    if (!updateServiceWorker) {
      window.location.reload();
      return;
    }
    try {
      await updateServiceWorker(true);
    } catch {
      window.location.reload();
    }
  }

  function installApp() {
    const prompt = installPrompt;
    if (!prompt) return;
    installPrompt = null;
    void prompt.prompt().catch(() => {});
  }

  function dismissInstall() {
    installPrompt = null;
    try {
      sessionStorage.setItem(INSTALL_DISMISSED_KEY, "1");
    } catch {
      // Storage can be unavailable in private modes; the prompt just reappears.
    }
  }

  onMount(() => {
    if (isTauri()) return;

    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      if (sessionStorage.getItem(INSTALL_DISMISSED_KEY) === "1") return;
      installPrompt = event as BeforeInstallPromptEvent;
    };

    const onInstalled = () => {
      installPrompt = null;
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);

    updateServiceWorker = registerSW({
      immediate: true,
      onOfflineReady() {
        offlineReady = true;
        if (offlineTimer !== null) clearTimeout(offlineTimer);
        offlineTimer = setTimeout(() => {
          offlineReady = false;
          offlineTimer = null;
        }, OFFLINE_READY_MS);
      },
      onNeedRefresh() {
        needRefresh = true;
      },
      onRegisterError(error) {
        console.warn("Service worker registration failed", error);
      },
    });

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
      if (offlineTimer !== null) clearTimeout(offlineTimer);
    };
  });
</script>

<div class="pwa-layer" aria-live="polite">
  {#if needRefresh}
    <div class="banner" role="status">
      <span class="message">A new version of Inkwell is ready.</span>
      <button type="button" class="button primary" onclick={applyUpdate}>
        Reload
      </button>
      <button
        type="button"
        class="button"
        onclick={() => {
          needRefresh = false;
        }}
      >
        Later
      </button>
    </div>
  {:else if showInstall}
    <div class="banner" role="status">
      <span class="message">Install Inkwell for offline use.</span>
      <button type="button" class="button primary" onclick={installApp}>
        Install
      </button>
      <button type="button" class="button" onclick={dismissInstall}>
        Not now
      </button>
    </div>
  {:else if showOffline}
    <div class="banner" role="status">
      <span class="message">Inkwell is ready to work offline.</span>
      <button type="button" class="button" onclick={dismissOffline}>
        OK
      </button>
    </div>
  {/if}
</div>

<style>
  .pwa-layer {
    position: fixed;
    top: 64px;
    left: 50%;
    z-index: 40;
    display: flex;
    justify-content: center;
    width: min(calc(100vw - 24px), 520px);
    transform: translateX(-50%);
    pointer-events: none;
  }

  .banner {
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: 100%;
    box-sizing: border-box;
    padding: 6px 6px 6px 14px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 10px;
    background-color: rgba(20, 20, 20, 0.92);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
    color: #f2f2f2;
    font-size: 13px;
    font-weight: 500;
    line-height: 1.35;
    pointer-events: auto;
  }

  .message {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .button {
    flex: none;
    min-width: 44px;
    height: 36px;
    padding: 0 12px;
    border: 1px solid rgba(255, 255, 255, 0.10);
    border-radius: 7px;
    background-color: rgba(255, 255, 255, 0.06);
    color: #e6e6e6;
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  .button:hover {
    background-color: rgba(255, 255, 255, 0.12);
  }

  .button.primary {
    border-color: rgba(130, 185, 255, 0.4);
    background-color: rgba(70, 130, 210, 0.55);
    color: #ffffff;
  }

  .button.primary:hover {
    background-color: rgba(70, 130, 210, 0.75);
  }
</style>
