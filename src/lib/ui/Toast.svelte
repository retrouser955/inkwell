<script lang="ts">
  let { message = "" }: { message?: string } = $props();
</script>

<div class="toast" class:visible={message !== ""} role="status">
  {message}
</div>

<style>
  .toast {
    position: absolute;
    left: 50%;
    bottom: 64px;
    transform: translate(-50%, 8px);
    padding: 8px 14px;
    border-radius: 8px;
    background: rgba(20, 20, 20, 0.82);
    color: #f2f2f2;
    font-size: 13px;
    font-weight: 500;
    letter-spacing: 0.01em;
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
    transition:
      opacity 140ms ease,
      transform 140ms ease;
  }

  .visible {
    opacity: 1;
    transform: translate(-50%, 0);
  }
</style>
