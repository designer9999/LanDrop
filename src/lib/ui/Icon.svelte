<!--
  Material Symbols icon (Styles/Icons.txt).
  The optical size follows the icon's size within the sizes the font is drawn
  for (20–48dp). The fill is 0 at rest and 1 when `filled`, or when a parent
  toggle sets `--app-icon-fill`; the change animates.
-->
<script lang="ts">
  import { specValues } from "../design/tokens";

  interface Props {
    name: string;
    /** Size in px. Default 24. */
    size?: number;
    /** Draw the filled style, for a selected state. */
    filled?: boolean;
  }
  let { name, size = specValues["icon-size"].dp, filled = false }: Props = $props();

  const opticalSize = $derived(
    Math.min(specValues["icon-size-max"].dp, Math.max(specValues["icon-size-min"].dp, size)),
  );
</script>

<span
  class="material-symbols-rounded icon"
  class:icon-filled={filled}
  aria-hidden="true"
  style:--icon-size="{size}px"
  style:--app-icon-optical-size={opticalSize}
>
  {name}
</span>

<style>
  .icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--icon-size);
    height: var(--icon-size);
    font-size: var(--icon-size);
    line-height: 1;
    vertical-align: middle;
  }
  .icon-filled {
    --app-icon-fill: 1;
  }
</style>
