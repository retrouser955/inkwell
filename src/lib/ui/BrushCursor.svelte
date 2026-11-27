<script lang="ts">
  interface Props {
    screenX: number;
    screenY: number;
    diameter: number;
    visible: boolean;
  }

  let { screenX, screenY, diameter, visible }: Props = $props();
</script>

{#if visible}
  <div
    class="cursor"
    style={`left:${screenX}px; top:${screenY}px; width:${diameter}px; height:${diameter}px;`}
  ></div>
{/if}

<style>
  .cursor {
    position: absolute;
    border: 1.5px solid rgba(255, 255, 255, 0.9);
    border-radius: 50%;
    box-shadow:
      0 0 0 1px rgba(0, 0, 0, 0.55),
      inset 0 0 0 1px rgba(0, 0, 0, 0.35);
    pointer-events: none;
    transform: translate(-50%, -50%);
  }
</style>
