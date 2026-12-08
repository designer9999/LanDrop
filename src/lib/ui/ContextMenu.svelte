<!--
  Material 3 Expressive vertical menu (Components/Menus.txt, token sets
  "Menus - Common" and "Menus - Color - Standard").

  Container: surface-container-low, large corners, level 2. Items: 44dp tall
  (48dp on touch screens, where the page asks for 48dp targets), 16dp side
  padding, 12dp between icon and label, label-large; extra-small corners,
  medium on the outer corners of the first and last item and all round a
  selected item. States are on-surface layers; a selected item is
  tertiary-container. On the web the page separates groups with a divider.

  Rendered once; driven by `menu` in menu-state. Arrow keys and Tab move
  within the menu, Enter selects, Escape / outside click / resize dismiss. A
  menu taller than the window scrolls. It enters expanding away from its
  anchor and leaves at once, as the page allows for desktop menus. The menu
  is moved to <body> so it stays usable above a modal layer.
-->
<script lang="ts">
  import { tick } from "svelte";
  import Divider from "./Divider.svelte";
  import Icon from "./Icon.svelte";
  import { menu, placeMenu, type MenuEntry, type MenuItem } from "./menu-state.svelte";
  import { portal } from "./portal";

  let surface: HTMLDivElement | undefined = $state();
  let left = $state(0);
  let top = $state(0);
  let origin = $state("top left");

  const request = $derived(menu.current);

  function isItem(entry: MenuEntry): entry is MenuItem {
    return typeof entry === "object" && "label" in entry;
  }

  $effect(() => {
    if (!request) return;
    // Measure after render, then keep the surface fully inside the window.
    void tick().then(() => {
      if (!surface || !request) return;
      // offsetWidth/Height: the layout size, unaffected by the entry animation.
      const size = { width: surface.offsetWidth, height: surface.offsetHeight };
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      ({ left, top, origin } = placeMenu(request, size, viewport));
      surface.querySelector<HTMLElement>("[data-menu-item]:not([disabled])")?.focus();
    });
  });

  function select(item: MenuItem) {
    if (item.disabled) return;
    menu.close();
    item.onselect();
  }

  function handleKeydown(event: KeyboardEvent) {
    if (!request || !surface) return;
    if (event.key === "Escape") {
      event.preventDefault();
      menu.close();
      return;
    }
    // Tab moves like the arrows: focus never leaves an open menu for the page
    // behind it.
    const forward = event.key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey);
    const backward = event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey);
    if (!forward && !backward && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const items = [...surface.querySelectorAll<HTMLElement>("[data-menu-item]:not([disabled])")];
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next = 0;
    if (forward) next = (index + 1) % items.length;
    else if (backward) next = index <= 0 ? items.length - 1 : index - 1;
    else if (event.key === "End") next = items.length - 1;
    items[next].focus();
  }

  function handlePointerDown(event: PointerEvent) {
    if (request && surface && !surface.contains(event.target as Node)) menu.close();
  }
</script>

<svelte:window
  onkeydown={handleKeydown}
  onpointerdowncapture={handlePointerDown}
  onresize={() => request && menu.close()}
  onblur={() => request && menu.close()}
/>

{#if request}
  <!-- This element stays here; the menu itself moves to <body>. -->
  <div hidden>
    <div
      bind:this={surface}
      class="menu"
      class:menu-upward={origin.startsWith("bottom")}
      role="menu"
      tabindex="-1"
      data-modal-layer
      data-floating-layer
      style:left="{left}px"
      style:top="{top}px"
      oncontextmenu={(event) => event.preventDefault()}
      {@attach portal}
    >
      {#each request.entries as entry, index (index)}
        {#if entry === "divider"}
          <div class="menu-divider"><Divider role="separator" /></div>
        {:else if isItem(entry)}
          <button
            type="button"
            class="menu-item state-layer focus-ring-inner"
            class:menu-item-danger={entry.danger}
            class:menu-item-selected={entry.selected}
            role={entry.selected === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={entry.selected}
            data-menu-item
            disabled={entry.disabled}
            onclick={() => select(entry)}
          >
            {#if entry.icon}<Icon name={entry.icon} filled={entry.selected} />{/if}
            <span class="menu-label">{entry.label}</span>
            {#if entry.hint}<span class="menu-hint">{entry.hint}</span>{/if}
          </button>
        {:else}
          <div class="menu-reactions" role="group" aria-label="Reactions">
            {#each entry.reactions as emoji (emoji)}
              <button
                type="button"
                class="menu-reaction state-layer focus-ring-inner"
                class:menu-reaction-selected={entry.selected === emoji}
                data-menu-item
                aria-label="React {emoji}"
                aria-pressed={entry.selected === emoji}
                onclick={() => {
                  menu.close();
                  entry.onreact(emoji);
                }}
              >
                {emoji}
              </button>
            {/each}
          </div>
        {/if}
      {/each}
    </div>
  </div>
{/if}

<style>
  .menu {
    --_item-height: var(--md-comp-menus-menu-item-height);
    position: fixed;
    z-index: var(--app-layer-menu);
    box-sizing: border-box;
    min-inline-size: var(--md-spec-menu-container-min-width);
    max-inline-size: min(
      var(--md-spec-menu-container-max-width),
      calc(100vw - 2 * var(--app-window-inset))
    );
    /* Never taller than the window: scroll instead. */
    max-block-size: calc(100vh - 2 * var(--app-window-inset));
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    padding: var(--md-comp-menus-group-padding);
    border-radius: var(--md-comp-menus-container-shape);
    background-color: var(--md-sys-color-surface-container-low);
    color: var(--md-sys-color-on-surface);
    box-shadow: var(--app-shadow-level2);
    outline: none;
    animation:
      menu-expand-down var(--app-motion-standard-decelerate) both,
      menu-fade-in var(--app-motion-enter-fade) both;
  }
  .menu-upward {
    animation:
      menu-expand-up var(--app-motion-standard-decelerate) both,
      menu-fade-in var(--app-motion-enter-fade) both;
  }
  /* The page asks for 48dp targets; a finger gets them. */
  @media (pointer: coarse) {
    .menu {
      --_item-height: var(--md-spec-target-size);
    }
  }
  @keyframes menu-fade-in {
    from {
      opacity: 0;
    }
  }
  /* The clip leaves room on the other three sides for the shadow. */
  @keyframes menu-expand-down {
    from {
      clip-path: inset(
        calc(-1 * var(--app-overlay-shadow-clearance))
          calc(-1 * var(--app-overlay-shadow-clearance)) 100%
          calc(-1 * var(--app-overlay-shadow-clearance))
      );
    }
    to {
      clip-path: inset(calc(-1 * var(--app-overlay-shadow-clearance)));
    }
  }
  @keyframes menu-expand-up {
    from {
      clip-path: inset(
        100% calc(-1 * var(--app-overlay-shadow-clearance))
          calc(-1 * var(--app-overlay-shadow-clearance))
          calc(-1 * var(--app-overlay-shadow-clearance))
      );
    }
    to {
      clip-path: inset(calc(-1 * var(--app-overlay-shadow-clearance)));
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .menu,
    .menu-upward {
      animation: menu-fade-in var(--app-motion-spring-fast-effects) both;
    }
  }

  .menu-item {
    --_shape: var(--md-comp-menus-menu-item-shape);
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: var(--md-comp-menus-menu-item-between-space);
    box-sizing: border-box;
    inline-size: 100%;
    min-block-size: var(--_item-height);
    padding-block: var(--md-comp-menus-menu-item-top-space);
    padding-inline: var(--md-comp-menus-menu-item-leading-space)
      var(--md-comp-menus-menu-item-trailing-space);
    border: 0;
    border-radius: var(--_shape);
    background-color: transparent;
    color: var(--md-sys-color-on-surface);
    font: var(--md-sys-typescale-label-large);
    letter-spacing: var(--md-sys-typescale-label-large-tracking);
    text-align: start;
    cursor: pointer;
  }
  .menu-item:first-child {
    border-start-start-radius: var(--md-comp-menus-menu-item-first-child-shape);
    border-start-end-radius: var(--md-comp-menus-menu-item-first-child-shape);
  }
  .menu-item:last-child {
    border-end-start-radius: var(--md-comp-menus-menu-item-last-child-shape);
    border-end-end-radius: var(--md-comp-menus-menu-item-last-child-shape);
  }
  .menu-item :global(.material-symbols-rounded) {
    width: var(--md-comp-menus-menu-item-leading-icon-size);
    height: var(--md-comp-menus-menu-item-leading-icon-size);
    font-size: var(--md-comp-menus-menu-item-leading-icon-size);
    color: var(--md-sys-color-on-surface-variant);
  }
  .menu-label {
    flex: 1;
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .menu-hint {
    color: var(--md-sys-color-on-surface-variant);
  }
  .menu-item-selected {
    border-radius: var(--md-comp-menus-menu-item-selected-shape);
    background-color: var(--md-sys-color-tertiary-container);
    color: var(--md-sys-color-on-tertiary-container);
  }
  .menu-item-selected :global(.material-symbols-rounded),
  .menu-item-selected .menu-hint {
    color: var(--md-sys-color-on-tertiary-container);
  }
  /* The app's destructive treatment: the error role in place of on-surface. */
  .menu-item-danger,
  .menu-item-danger :global(.material-symbols-rounded) {
    color: var(--md-sys-color-error);
  }
  .menu-item:disabled,
  .menu-item:disabled :global(.material-symbols-rounded),
  .menu-item:disabled .menu-hint {
    color: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-menus-standard-menu-item-disabled-label-text-opacity) * 100%),
      transparent
    );
    cursor: default;
  }

  .menu-divider {
    flex-shrink: 0;
    padding-block: var(--md-spec-menu-divider-vertical-padding);
  }

  .menu-reactions {
    display: flex;
    flex-shrink: 0;
    gap: var(--md-comp-menus-gap);
    padding: var(--md-sys-measurement-space50) var(--md-sys-measurement-space75);
  }
  .menu-reaction {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-inline-size: var(--md-comp-icon-button-small-container-height);
    block-size: var(--md-comp-icon-button-small-container-height);
    padding: 0;
    border: 0;
    border-radius: var(--md-sys-shape-corner-full);
    background-color: transparent;
    color: var(--md-sys-color-on-surface);
    font-size: var(--md-comp-menus-menu-item-leading-icon-size);
    line-height: 1;
    cursor: pointer;
    transition: background-color var(--app-motion-spring-fast-effects);
  }
  .menu-reaction-selected {
    background-color: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }
  @media (pointer: coarse) {
    .menu-reaction {
      block-size: var(--md-spec-target-size);
    }
  }
</style>
