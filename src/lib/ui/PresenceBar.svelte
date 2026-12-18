<script lang="ts">
  import { presenceColor } from "$lib/collab/protocol";
  import { collab } from "$lib/state/collab.svelte";

  const visibleUsers = $derived(collab.users.slice(0, 5));
  const extraUsers = $derived(Math.max(0, collab.users.length - 5));
  const summary = $derived(
    collab.users
      .map((user) =>
        user.connectionId === collab.connectionId
          ? `${user.name} (you)`
          : user.name,
      )
      .join(", "),
  );
</script>

{#if collab.status !== "disconnected"}
  <div
    class="presence"
    class:live={collab.status === "connected"}
    class:reconnecting={collab.status === "reconnecting"}
    title={collab.status === "connected"
      ? `Collaborating: ${summary}`
      : collab.error || "Connecting to collaboration…"}
    role="status"
  >
    <span class="status-dot" aria-hidden="true"></span>

    {#if collab.status === "connected"}
      <span class="avatars" aria-hidden="true">
        {#each visibleUsers as user (user.connectionId)}
          <span
            class="avatar"
            class:self={user.connectionId === collab.connectionId}
            style={`--presence-color:${presenceColor(user.userId)}`}
            title={`${user.name}${user.connectionId === collab.connectionId
              ? " (you)"
              : ""} · ${user.role}`}
          >
            <span class="avatar-initial">
              {user.name.slice(0, 1).toUpperCase() || "?"}
            </span>
            {#if user.avatarURL}
              <img
                class="avatar-image"
                src={user.avatarURL}
                alt=""
                referrerpolicy="no-referrer"
                onerror={(event) => {
                  const image = event.currentTarget;
                  if (image instanceof HTMLElement) image.style.display = "none";
                }}
              />
            {/if}
          </span>
        {/each}
        {#if extraUsers > 0}
          <span class="more">+{extraUsers}</span>
        {/if}
      </span>
      <span class="label">Live</span>
    {:else if collab.status === "reconnecting"}
      <span class="label">Reconnecting…</span>
    {:else}
      <span class="label">Connecting…</span>
    {/if}
  </div>
{/if}

<style>
  .presence {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 9px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 999px;
    background-color: rgba(255, 255, 255, 0.04);
    color: rgba(255, 255, 255, 0.6);
    font-size: 10px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    white-space: nowrap;
    user-select: none;
  }

  .status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background-color: rgba(255, 255, 255, 0.35);
  }

  .presence.live .status-dot {
    background-color: #7fe0a6;
    box-shadow: 0 0 6px rgba(127, 224, 166, 0.65);
  }

  .presence.reconnecting .status-dot {
    background-color: #ffcf70;
  }

  .avatars {
    display: flex;
    align-items: center;
  }

  .avatar {
    position: relative;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    margin-left: -5px;
    overflow: hidden;
    border: 1px solid rgba(20, 20, 20, 0.9);
    border-radius: 50%;
    background-color: var(--presence-color, #79a9ff);
    color: #121212;
    font-size: 10px;
    font-weight: 700;
    line-height: 1;
    text-transform: none;
  }

  .avatar-initial {
    line-height: 1;
  }

  .avatar-image {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .avatar:first-child {
    margin-left: 0;
  }

  .avatar.self {
    box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.55);
  }

  .more {
    margin-left: 4px;
    font-size: 10px;
  }
</style>
