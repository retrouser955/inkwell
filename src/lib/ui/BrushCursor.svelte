<script lang="ts">
  interface Props {
    diameter: number;
    visible: boolean;
    element?: HTMLDivElement | null;
  }

  let { diameter, visible, element = $bindable(null) }: Props = $props();
</script>

{#if visible}
  <div
    bind:this={element}
    class="cursor"
    style={`width:${diameter}px; height:${diameter}px;`}
  ></div>
{/if}

<style>
  .cursor {
    position: absolute;
    left: 0;
    top: 0;
    border: 1.5px solid rgba(255, 255, 255, 0.9);
    border-radius: 50%;
    box-shadow:
      0 0 0 1px rgba(0, 0, 0, 0.55),
      inset 0 0 0 1px rgba(0, 0, 0, 0.35);
    pointer-events: none;
    transform: translate(-50%, -50%);
    will-change: transform;
  }
</style>
