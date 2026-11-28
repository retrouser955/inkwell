<script lang="ts">
  /**
   * Inkwell mark. Artwork is kept in sync with the master icon source at
   * src-tauri/icons/app-icon.svg (and static/favicon.svg).
   */
  let {
    size = 24,
    label = "Inkwell",
  }: { size?: number; label?: string } = $props();
</script>

<svg
  class="logo"
  width={size}
  height={size}
  viewBox="0 0 1024 1024"
  role="img"
  aria-label={label}
>
  <rect x="56" y="56" width="912" height="912" rx="210" fill="#F4E7D0" />
  <circle cx="512" cy="512" r="330" fill="#E3A93C" />
  <line
    x1="782"
    y1="238"
    x2="512"
    y2="508"
    stroke="#24343D"
    stroke-width="132"
    stroke-linecap="round"
  />
  <path
    d="M 376 526 L 492 642 Q 345 709 214 805 Q 308 674 376 526 Z"
    fill="#24343D"
    stroke="#24343D"
    stroke-width="16"
    stroke-linejoin="round"
  />
  <line
    x1="518"
    y1="502"
    x2="438"
    y2="582"
    stroke="#CF5C36"
    stroke-width="176"
    stroke-linecap="butt"
  />
</svg>

<style>
  .logo {
    display: block;
    flex: none;
    pointer-events: none;
  }
</style>
