<script lang="ts">
  import { auth } from "$lib/state/auth.svelte";

  let { onNotice }: { onNotice: (message: string) => void } = $props();

  let menuOpen = $state(false);
  let anchor = $state<HTMLDivElement | null>(null);

  const label = $derived(
    auth.status === "signingIn"
      ? "Signing in…"
      : auth.status === "signedIn"
        ? auth.user?.name || auth.user?.username || "Account"
        : "Account",
  );

  const initials = $derived(
    (auth.user?.name || auth.user?.username || "?")
      .trim()
      .slice(0, 1)
      .toUpperCase() || "?",
  );

  $effect(() => {
    if (!menuOpen) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (anchor && target instanceof Node && anchor.contains(target)) {
        return;
      }
      menuOpen = false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") menuOpen = false;
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  });

  async function signIn(): Promise<void> {
    const signedIn = await auth.signInWithDiscord();
    if (signedIn) {
      menuOpen = false;
      const name = auth.user?.name || auth.user?.username || "Discord user";
      onNotice(`Signed in as ${name}`);
    }
  }
</script>

<div class="account-anchor" bind:this={anchor}>
  <button
    type="button"
    class="text-button account-button"
    aria-haspopup="menu"
    aria-expanded={menuOpen}
    title="Account"
    onclick={() => {
      menuOpen = !menuOpen;
    }}
  >
    <span class="account-label">{label}</span>
  </button>

  {#if menuOpen}
    <div class="account-menu" role="menu">
      <div class="account-title">Account</div>

      {#if auth.status === "signedIn" && auth.user}
        <div class="profile">
          {#if auth.user.avatarURL}
            <img
              class="avatar"
              src={auth.user.avatarURL}
              alt=""
              referrerpolicy="no-referrer"
            />
          {:else}
            <span class="avatar avatar-fallback" aria-hidden="true">
              {initials}
            </span>
          {/if}
          <div class="profile-text">
            <div class="profile-name">
              {auth.user.name || auth.user.username || "Discord user"}
            </div>
            {#if auth.user.username}
              <div class="profile-detail">@{auth.user.username}</div>
            {/if}
          </div>
        </div>
        <div class="signed-in-note">Signed in with Discord</div>
        <button
          type="button"
          class="menu-button"
          role="menuitem"
          onclick={() => {
            auth.signOut();
            menuOpen = false;
            onNotice("Signed out");
          }}
        >
          Sign out
        </button>
      {:else if auth.status === "signingIn"}
        <p class="hint">Finish signing in with Discord in your browser.</p>
        <button
          type="button"
          class="menu-button"
          role="menuitem"
          onclick={() => {
            auth.cancelSignIn();
          }}
        >
          Cancel sign-in
        </button>
      {:else}
        {#if auth.available}
          <p class="hint">Sign in with Discord to use cloud features.</p>
          <button
            type="button"
            class="menu-button primary"
            role="menuitem"
            onclick={() => {
              void signIn();
            }}
          >
            Sign in with Discord
          </button>
        {:else}
          <p class="hint">
            Discord sign-in is not available in this environment.
          </p>
        {/if}
        {#if auth.error}
          <p class="error">{auth.error}</p>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .account-anchor {
    position: relative;
  }

  .text-button {
    height: 36px;
    padding: 0 12px;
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

  .account-button {
    max-width: 128px;
  }

  .account-label {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .account-menu {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    z-index: 6;
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 230px;
    box-sizing: border-box;
    padding: 10px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 12px;
    background-color: rgba(28, 28, 28, 0.98);
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
    pointer-events: auto;
  }

  .account-title {
    color: rgba(255, 255, 255, 0.5);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }

  .profile {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .avatar {
    flex: 0 0 auto;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    object-fit: cover;
    background-color: rgba(255, 255, 255, 0.12);
  }

  .avatar-fallback {
    display: grid;
    place-items: center;
    color: rgba(255, 255, 255, 0.85);
    font-size: 15px;
    font-weight: 600;
  }

  .profile-text {
    min-width: 0;
  }

  .profile-name {
    overflow: hidden;
    color: #ffffff;
    font-size: 13px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .profile-detail {
    overflow: hidden;
    color: rgba(255, 255, 255, 0.55);
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .signed-in-note {
    color: rgba(255, 255, 255, 0.5);
    font-size: 11px;
  }

  .hint {
    margin: 0;
    color: rgba(255, 255, 255, 0.62);
    font-size: 12px;
    line-height: 1.4;
  }

  .error {
    margin: 0;
    color: #ff8a80;
    font-size: 12px;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }

  .menu-button {
    width: 100%;
    min-height: 36px;
    padding: 0 10px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 8px;
    background: transparent;
    color: rgba(255, 255, 255, 0.82);
    font-size: 12px;
    text-align: left;
    cursor: pointer;
    touch-action: manipulation;
  }

  .menu-button:hover {
    background-color: rgba(255, 255, 255, 0.08);
  }

  .menu-button.primary {
    border-color: rgba(88, 101, 242, 0.65);
    background-color: rgba(88, 101, 242, 0.32);
    color: #ffffff;
    text-align: center;
  }

  .menu-button.primary:hover {
    background-color: rgba(88, 101, 242, 0.48);
  }
</style>
