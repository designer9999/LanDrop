<!--
  A device's avatar: its initial or chosen icon on its own colour.

  Sizes follow Material where it names one: `bar` is the app bar's avatar
  (32dp), `list` the list item's (40dp); `large` is the app's, for the head of
  a device's dialog. The colours are the theme's avatar roles, so initials
  read on every one of them. A selected avatar morphs from a circle to a
  rounded square. `online` adds a presence mark: a filled dot when the device
  is reachable, a hollow ring when it is not, so the two differ by shape and
  not only by colour.
-->
<script lang="ts">
  import { AVATAR_COLOR_COUNT } from "$lib/theme/m3-color";
  import Icon from "$lib/ui/Icon.svelte";

  interface Props {
    name: string;
    /** Index of the device's colour. */
    color: number;
    icon?: string;
    size?: "bar" | "list" | "large";
    selected?: boolean;
    /** Show a presence mark (true online, false offline, undefined none). */
    online?: boolean;
  }

  let { name, color, icon, size = "list", selected = false, online }: Props = $props();

  const initial = $derived([...name.trim()][0]?.toUpperCase() ?? "?");
  const role = $derived(
    (((color % AVATAR_COLOR_COUNT) + AVATAR_COLOR_COUNT) % AVATAR_COLOR_COUNT) + 1,
  );
  const iconSize = $derived({ bar: 20, list: 24, large: 32 }[size]);
</script>

<span class="avatar-box avatar-{size}">
  <span
    class="avatar"
    class:avatar-selected={selected}
    style:--_color="var(--app-color-avatar{role})"
    aria-hidden="true"
  >
    {#if icon}
      <Icon name={icon} size={iconSize} />
    {:else}
      {initial}
    {/if}
  </span>
  {#if online !== undefined}
    <span class="presence" class:presence-offline={!online} aria-hidden="true"></span>
  {/if}
</span>

<style>
  .avatar-box {
    --_size: var(--md-comp-list-list-item-leading-avatar-size);
    --_type: var(--md-sys-typescale-title-medium);
    position: relative;
    display: inline-flex;
    flex-shrink: 0;
    inline-size: var(--_size);
    block-size: var(--_size);
  }
  .avatar-bar {
    --_size: var(--md-comp-app-bar-avatar-size);
    --_type: var(--md-sys-typescale-title-small);
  }
  .avatar-large {
    --_size: var(--app-avatar-large-size);
    --_type: var(--md-sys-typescale-title-large);
  }
  .avatar {
    display: flex;
    align-items: center;
    justify-content: center;
    inline-size: 100%;
    block-size: 100%;
    /* Fully rounded, as a length the corner can morph from. */
    border-radius: calc(var(--_size) / 2);
    background-color: var(--_color);
    color: var(--app-color-on-avatar);
    font: var(--_type);
    user-select: none;
    transition: border-radius var(--app-motion-spring-fast-spatial);
  }
  .avatar-selected {
    border-radius: var(--md-sys-shape-corner-medium);
  }

  /* The presence mark sits on the avatar's trailing bottom corner, cut out of
     it by a ring in the colour of whatever is behind the avatar. */
  .presence {
    --_mark: max(var(--app-presence-min-size), calc(var(--_size) * var(--app-presence-share)));
    --_ring: var(--avatar-ring, var(--md-sys-color-surface));
    position: absolute;
    inset-block-end: calc(-1 * var(--md-sys-measurement-space25));
    inset-inline-end: calc(-1 * var(--md-sys-measurement-space25));
    box-sizing: content-box;
    inline-size: var(--_mark);
    block-size: var(--_mark);
    border: var(--md-sys-measurement-space25) solid var(--_ring);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--app-color-success);
  }
  .presence-offline {
    background-color: var(--md-sys-color-outline);
  }
  /* Offline: hollow. */
  .presence-offline::after {
    content: "";
    position: absolute;
    inset: var(--md-sys-measurement-space25);
    border-radius: inherit;
    background-color: var(--_ring);
  }

  @media (prefers-reduced-motion: reduce) {
    .avatar {
      transition: none;
    }
  }
</style>
