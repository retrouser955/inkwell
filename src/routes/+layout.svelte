<script lang="ts">
  import "../app.css";
  import PwaPrompts from "$lib/ui/PwaPrompts.svelte";

  let { children } = $props();

  $effect(() => {
    const onContextMenu = (event: MouseEvent) => event.preventDefault();

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) event.preventDefault();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (!import.meta.env.PROD) return;
      const key = event.key.toLowerCase();
      if (
        event.key === "F5" ||
        ((event.ctrlKey || event.metaKey) && key === "r")
      ) {
        event.preventDefault();
      }
    };

    const onGesture = (event: Event) => event.preventDefault();

    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("gesturestart", onGesture);
    window.addEventListener("gesturechange", onGesture);
    window.addEventListener("gestureend", onGesture);

    return () => {
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("gesturestart", onGesture);
      window.removeEventListener("gesturechange", onGesture);
      window.removeEventListener("gestureend", onGesture);
    };
  });
</script>

{@render children()}
<PwaPrompts />
