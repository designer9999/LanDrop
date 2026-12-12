<!--
  Design-system gallery: every primitive in every variant, size and state, in
  the current theme. Development only; open the dev server with `?gallery`.

  URL parameters, for screenshots:
    scheme=light|dark   (default: the system's preference)
    seed=<hex>          seed colour, without the #
    variant=<id>        scheme variant, for example tonalSpot
-->
<script lang="ts">
  import {
    duration,
    elevation,
    shapeCorner,
    space,
    typescale,
    windowSizeClass,
    windowSizeClassOf,
  } from "$lib/design/tokens";
  import { applyThemeToDOM } from "$lib/theme/apply-theme";
  import { colorCustomProperty, THEME_COLOR_ROLES, toKebab } from "$lib/theme/color-roles";
  import {
    DEFAULT_THEME,
    generateColorTokens,
    PRESETS,
    VARIANT_INFO,
    type SchemeVariant,
  } from "$lib/theme/m3-color";
  import Badge from "$lib/ui/Badge.svelte";
  import Button from "$lib/ui/Button.svelte";
  import Card from "$lib/ui/Card.svelte";
  import ContextMenu from "$lib/ui/ContextMenu.svelte";
  import SearchField from "$lib/ui/SearchField.svelte";
  import Dialog from "$lib/ui/Dialog.svelte";
  import Divider from "$lib/ui/Divider.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import LoadingIndicator from "$lib/ui/LoadingIndicator.svelte";
  import { menu, MENU_DIVIDER, type MenuEntry, type MenuItem } from "$lib/ui/menu-state.svelte";
  import Overlay from "$lib/ui/Overlay.svelte";
  import ProgressIndicator from "$lib/ui/ProgressIndicator.svelte";
  import Slider from "$lib/ui/Slider.svelte";
  import Snackbar from "$lib/ui/Snackbar.svelte";
  import Switch from "$lib/ui/Switch.svelte";
  import TextField from "$lib/ui/TextField.svelte";
  import { tooltip } from "$lib/ui/tooltip-state.svelte";

  const params = new URLSearchParams(window.location.search);
  const variantIds = VARIANT_INFO.map((info) => info.id);
  const requestedVariant = params.get("variant") as SchemeVariant | null;
  const requestedSeed = params.get("seed");
  const requestedScheme = params.get("scheme");

  let seed = $state(requestedSeed ? `#${requestedSeed}` : DEFAULT_THEME.seedColor);
  let variant = $state<SchemeVariant>(
    requestedVariant && variantIds.includes(requestedVariant)
      ? requestedVariant
      : DEFAULT_THEME.variant,
  );
  let isDark = $state(
    requestedScheme
      ? requestedScheme === "dark"
      : window.matchMedia("(prefers-color-scheme: dark)").matches,
  );

  $effect(() => {
    applyThemeToDOM(generateColorTokens(seed, variant, isDark), isDark);
  });

  let windowWidth = $state(window.innerWidth);

  // `#section` in the URL scrolls to that section once it exists.
  $effect(() => {
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView();
  });

  // Demo state
  const buttonStyles = ["elevated", "filled", "tonal", "outlined", "text", "error"] as const;
  const buttonSizes = ["xsmall", "small", "medium", "large", "xlarge"] as const;
  const iconButtonStyles = ["standard", "filled", "tonal", "outlined"] as const;
  const iconButtonWidths = ["narrow", "default", "wide"] as const;
  const typeStyles = Object.keys(typescale.baseline);
  const corners = Object.keys(shapeCorner);
  const levels = Object.keys(elevation);

  let favourite = $state(true);
  let pinned = $state(false);
  let name = $state("");
  let filledName = $state("Pixel 9");
  let hotkey = $state("F33");
  let notes = $state("");
  let wifi = $state(true);
  let sounds = $state(false);
  let volume = $state(40);
  let quality = $state(2);
  let selectedConversation = $state("pixel");
  let galleryDisclosure = $state(false);
  let cardClicks = $state(0);
  let sortBy = $state("name");

  let dialogOpen = $state(false);
  let searchQuery = $state("");
  let iconDialogOpen = $state(false);
  let formDialogOpen = $state(false);
  let longDialogOpen = $state(false);
  // A dialog that exists only while it is open, like the device settings.
  let mountedDialog = $state(false);
  let mountedDialogOpen = $state(false);
  let drawerOpen = $state(false);
  let sheetOpen = $state(false);
  let viewerOpen = $state(false);
  let dialogResult = $state("—");

  let snackbarVisible = $state(false);
  let snackbarMessage = $state("");
  let snackbarSeq = $state(0);
  let snackbarAction = $state<string | undefined>();
  let snackbarClosable = $state(false);

  function showSnackbar(message: string, action?: string, closable = false) {
    snackbarMessage = message;
    snackbarAction = action;
    snackbarClosable = closable;
    snackbarSeq += 1;
    snackbarVisible = true;
  }

  function menuEntries(): MenuEntry[] {
    const item = (label: string, icon: string, more: Partial<MenuItem> = {}): MenuItem => ({
      kind: "item",
      label,
      icon,
      onselect: () => {},
      ...more,
    });
    return [
      {
        kind: "reactions",
        reactions: ["👍", "❤️", "😂", "😮", "🎉"],
        selected: "❤️",
        onreact: () => {},
      },
      MENU_DIVIDER,
      item("Reply", "reply"),
      item("Copy", "content_copy", { hint: "Ctrl+C" }),
      item("Forward", "forward", { disabled: true }),
      MENU_DIVIDER,
      item("Delete", "delete", { danger: true }),
    ];
  }

  function sortEntries(): MenuEntry[] {
    return (["name", "date", "size"] as const).map((key) => ({
      kind: "item",
      label: `Sort by ${key}`,
      icon: "sort",
      selected: sortBy === key,
      onselect: () => (sortBy = key),
    }));
  }
</script>

<svelte:window bind:innerWidth={windowWidth} />

<main class="gallery bg-surface text-on-surface">
  <header class="gallery-header bg-surface-container layer-raised medium:sticky medium:top-0">
    <div class="gallery-title">
      <h1 class="type-title-large-emphasized">LanDrop design system</h1>
      <p class="type-body-small text-on-surface-variant">
        {windowWidth}px · {windowSizeClassOf(windowWidth)} window ·
        {isDark ? "dark" : "light"} · {variant}
      </p>
    </div>
    <label class="gallery-control type-label-large">
      Dark
      <Switch bind:checked={isDark} icons aria-label="Dark scheme" />
    </label>
    <div class="gallery-swatches" role="group" aria-label="Seed colour">
      {#each PRESETS as { name, color } (color)}
        <button
          type="button"
          class="gallery-seed"
          class:gallery-seed-selected={seed.toLowerCase() === color.toLowerCase()}
          style:background-color={color}
          aria-label="Seed {name}"
          aria-pressed={seed.toLowerCase() === color.toLowerCase()}
          onclick={() => (seed = color)}
        ></button>
      {/each}
    </div>
    <div class="gallery-row" role="group" aria-label="Scheme variant">
      {#each VARIANT_INFO as info (info.id)}
        <Button
          size="xsmall"
          variant={variant === info.id ? "tonal" : "outlined"}
          onclick={() => (variant = info.id)}
        >
          {info.name}
        </Button>
      {/each}
    </div>
  </header>

  <section class="gallery-section" id="buttons">
    <h2 class="type-headline-small">Button</h2>
    <p class="type-body-medium text-on-surface-variant">
      Five colour styles and the app's error treatment, in the small size.
    </p>
    <div class="gallery-row">
      {#each buttonStyles as style (style)}
        <Button variant={style} id="button-{style}">
          {style}
        </Button>
      {/each}
    </div>
    <h3 class="type-title-small">With icon</h3>
    <div class="gallery-row">
      {#each buttonStyles as style (style)}
        <Button variant={style}><Icon name="send" />Send</Button>
      {/each}
    </div>
    <h3 class="type-title-small">Disabled</h3>
    <div class="gallery-row">
      {#each buttonStyles as style (style)}
        <Button variant={style} disabled><Icon name="send" />{style}</Button>
      {/each}
    </div>
    <h3 class="type-title-small">Sizes, round and square</h3>
    <div class="gallery-row gallery-row-end">
      {#each buttonSizes as size (size)}
        <Button {size}><Icon name="add" />{size}</Button>
      {/each}
    </div>
    <div class="gallery-row gallery-row-end">
      {#each buttonSizes as size (size)}
        <Button {size} shape="square" variant="tonal">{size}</Button>
      {/each}
    </div>
    <h3 class="type-title-small">Full width</h3>
    <Button full variant="outlined"><Icon name="create_new_folder" />Choose a folder</Button>
  </section>

  <section class="gallery-section" id="icon-buttons">
    <h2 class="type-headline-small">Icon button</h2>
    <div class="gallery-row">
      {#each iconButtonStyles as style (style)}
        <IconButton variant={style} title="Settings ({style})" id="icon-button-{style}">
          <Icon name="settings" />
        </IconButton>
      {/each}
      {#each iconButtonStyles as style (style)}
        <IconButton variant={style} title="Disabled" disabled><Icon name="settings" /></IconButton>
      {/each}
    </div>
    <h3 class="type-title-small">Toggle: unselected and selected</h3>
    <div class="gallery-row">
      {#each iconButtonStyles as style (style)}
        <IconButton variant={style} title="Favourite" selected={false}>
          <Icon name="favorite" />
        </IconButton>
        <IconButton variant={style} title="Favourite" selected={true}>
          <Icon name="favorite" />
        </IconButton>
      {/each}
      <IconButton
        variant="tonal"
        id="icon-toggle"
        title={favourite ? "Remove from favourites" : "Add to favourites"}
        selected={favourite}
        onclick={() => (favourite = !favourite)}
      >
        <Icon name="favorite" />
      </IconButton>
      <IconButton
        variant="outlined"
        shape="square"
        title={pinned ? "Unpin" : "Pin"}
        selected={pinned}
        onclick={() => (pinned = !pinned)}
      >
        <Icon name="keep" />
      </IconButton>
    </div>
    <h3 class="type-title-small">Sizes and widths</h3>
    {#each iconButtonWidths as width (width)}
      <div class="gallery-row gallery-row-end">
        {#each buttonSizes as size (size)}
          <IconButton variant="filled" {size} {width} title="{size}, {width}">
            <Icon name="edit" />
          </IconButton>
        {/each}
      </div>
    {/each}
    <h3 class="type-title-small">With a badge</h3>
    <div class="gallery-row">
      <IconButton title="Conversations, 3 unread">
        <Badge value={3}><Icon name="menu" /></Badge>
      </IconButton>
      <IconButton title="Notifications, new">
        <Badge><Icon name="notifications" /></Badge>
      </IconButton>
      <IconButton variant="tonal" title="Inbox, more than 999 unread">
        <Badge value={1200}><Icon name="inbox" /></Badge>
      </IconButton>
    </div>
  </section>

  <section class="gallery-section" id="text-fields">
    <h2 class="type-headline-small">Text field</h2>
    <div class="gallery-grid">
      <TextField label="Device name" bind:value={name} supportingText="Shown to other devices" />
      <TextField label="Device name" bind:value={filledName} leadingIcon="devices" />
      <TextField
        label="Quick send shortcut"
        bind:value={hotkey}
        error
        supportingText="F33 is not a key on this keyboard"
      />
      <TextField label="Disabled" value="Read only" disabled supportingText="Set by your admin" />
      <SearchField label="Search devices" bind:value={searchQuery} />
      <TextField label="Port" value="29171" mono trailingIcon="lan" />
      <TextField aria-label="No label" placeholder="A field without a label" />
      <TextField label="Notes" bind:value={notes} multiline rows={3} />
    </div>
  </section>

  <section class="gallery-section" id="selection">
    <h2 class="type-headline-small">Switch</h2>
    <div class="gallery-row">
      <Switch bind:checked={wifi} aria-label="Wi-Fi" id="switch-on" />
      <Switch bind:checked={sounds} aria-label="Sounds" id="switch-off" />
      <Switch checked={true} icons aria-label="With icon, on" />
      <Switch checked={false} icons="both" aria-label="With icons, off" />
      <Switch checked={true} disabled aria-label="Disabled, on" />
      <Switch checked={false} disabled aria-label="Disabled, off" />
      <Switch checked={true} disabled icons aria-label="Disabled with icon, on" />
    </div>

    <h2 class="type-headline-small">Slider</h2>
    <div class="gallery-stack">
      <Slider bind:value={volume} aria-label="Volume" />
      <Slider bind:value={quality} min={0} max={4} step={1} stops aria-label="Quality" />
      <Slider value={0} aria-label="At the start" />
      <Slider value={100} aria-label="At the end" />
      <Slider value={60} disabled aria-label="Disabled" />
      <p class="type-body-small text-on-surface-variant">Volume {volume} · quality {quality}</p>
    </div>
  </section>

  <section class="gallery-section" id="cards">
    <h2 class="type-headline-small">Card</h2>
    <div class="gallery-grid">
      {#each ["elevated", "filled", "outlined"] as const as style (style)}
        <Card variant={style}>
          <p class="type-title-medium">{style}</p>
          <p class="type-body-medium text-on-surface-variant">A card that only holds content.</p>
        </Card>
      {/each}
      {#each ["elevated", "filled", "outlined"] as const as style (style)}
        <Card variant={style} onclick={() => (cardClicks += 1)}>
          <p class="type-title-medium">{style}, interactive</p>
          <p class="type-body-medium text-on-surface-variant">Pressed {cardClicks} times.</p>
        </Card>
      {/each}
      <Card variant="filled" onclick={() => {}} disabled>
        <p class="type-title-medium">Disabled</p>
        <p class="type-body-medium text-on-surface-variant">Cannot be pressed.</p>
      </Card>
    </div>
  </section>

  <section class="gallery-section" id="lists">
    <h2 class="type-headline-small">List item</h2>
    <div class="gallery-list bg-surface-container">
      <ListItem
        position="first"
        supportingText="Photo · 2 min ago"
        trailingText="14:02"
        selected={selectedConversation === "pixel"}
        onclick={() => (selectedConversation = "pixel")}
      >
        {#snippet leading()}<span class="gallery-avatar type-title-medium">P</span>{/snippet}
        Pixel 9
      </ListItem>
      <ListItem
        supportingText="You: see you tomorrow"
        trailingText="Mon"
        selected={selectedConversation === "thinkpad"}
        onclick={() => (selectedConversation = "thinkpad")}
      >
        {#snippet leading()}<span class="gallery-avatar type-title-medium">T</span>{/snippet}
        {#snippet trailing()}<Badge value={2} aria-label="2 unread" />{/snippet}
        ThinkPad
      </ListItem>
      <ListItem supportingText="Offline" disabled onclick={() => {}}>
        {#snippet leading()}<Icon name="tablet" />{/snippet}
        Old tablet
      </ListItem>
      <ListItem
        position="last"
        lines={3}
        overline="Shared folder"
        supportingText="A long description that runs over two lines to show how the three-line item clamps its supporting text when there is more than fits."
      >
        {#snippet leading()}<Icon name="folder" />{/snippet}
        {#snippet trailing()}<Switch checked={true} aria-label="Sync folder" />{/snippet}
        Documents
      </ListItem>
    </div>
    <h3 class="type-title-small">One line, and dividers</h3>
    <div class="gallery-list bg-surface-container">
      <ListItem position="first" onclick={() => {}}>
        {#snippet leading()}<Icon name="wifi" />{/snippet}
        Network
      </ListItem>
      <Divider inset="start" />
      <ListItem
        supportingText={galleryDisclosure ? "Shown below" : "Hidden"}
        aria-expanded={galleryDisclosure}
        onclick={() => (galleryDisclosure = !galleryDisclosure)}
      >
        {#snippet leading()}<Icon name="bug_report" />{/snippet}
        {#snippet trailing()}<Icon
            name={galleryDisclosure ? "expand_less" : "expand_more"}
          />{/snippet}
        Shows and hides (aria-expanded)
      </ListItem>
      <Divider inset="start" />
      <ListItem position="last" href="#lists">
        {#snippet leading()}<Icon name="info" />{/snippet}
        {#snippet trailing()}<Icon name="chevron_right" />{/snippet}
        About (a link)
      </ListItem>
    </div>
    <div class="gallery-row">
      <span class="type-body-medium">Full width</span>
    </div>
    <Divider />
    <div class="gallery-row gallery-row-stretch">
      <span class="type-body-medium">Vertical</span>
      <Divider vertical />
      <span class="type-body-medium">between</span>
      <Divider vertical inset="middle" />
      <span class="type-body-medium">items</span>
    </div>
  </section>

  <section class="gallery-section" id="layers">
    <h2 class="type-headline-small">Dialog, menu, snackbar, tooltip</h2>
    <div class="gallery-row">
      <Button variant="tonal" id="open-dialog" onclick={() => (dialogOpen = true)}>Dialog</Button>
      <Button variant="tonal" id="open-icon-dialog" onclick={() => (iconDialogOpen = true)}>
        Dialog with icon
      </Button>
      <Button variant="tonal" id="open-form-dialog" onclick={() => (formDialogOpen = true)}>
        Dialog with a form
      </Button>
      <Button variant="tonal" id="open-long-dialog" onclick={() => (longDialogOpen = true)}>
        Long dialog
      </Button>
      <Button
        variant="tonal"
        id="open-mounted-dialog"
        onclick={() => {
          mountedDialog = true;
          mountedDialogOpen = true;
        }}
      >
        Mounted per opening
      </Button>
      <span class="type-body-medium text-on-surface-variant">Last answer: {dialogResult}</span>
    </div>
    <div class="gallery-row">
      <Button variant="outlined" id="open-drawer" onclick={() => (drawerOpen = true)}>
        Drawer (start)
      </Button>
      <Button variant="outlined" id="open-sheet" onclick={() => (sheetOpen = true)}>
        Sheet (end)
      </Button>
      <Button variant="outlined" id="open-viewer" onclick={() => (viewerOpen = true)}>
        Full window
      </Button>
    </div>
    <div class="gallery-row">
      <Button
        variant="outlined"
        id="open-menu"
        onclick={(event) => menu.openAt(event.currentTarget, menuEntries())}
      >
        <Icon name="more_vert" />Menu
      </Button>
      <Button
        variant="outlined"
        id="open-selection-menu"
        onclick={(event) => menu.openAt(event.currentTarget, sortEntries())}
      >
        <Icon name="sort" />Sorted by {sortBy}
      </Button>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="gallery-context type-body-medium text-on-surface-variant"
        oncontextmenu={(event) => {
          event.preventDefault();
          menu.open(event.clientX, event.clientY, menuEntries());
        }}
      >
        Right-click here
      </div>
    </div>
    <div class="gallery-row">
      <Button
        variant="outlined"
        id="show-snackbar"
        onclick={() => showSnackbar("Log copied to clipboard")}
      >
        Snackbar
      </Button>
      <Button
        variant="outlined"
        id="show-snackbar-action"
        onclick={() => showSnackbar("Conversation deleted", "Undo")}
      >
        With action
      </Button>
      <Button
        variant="outlined"
        id="show-snackbar-long"
        onclick={() =>
          showSnackbar(
            "Re-linked 14 saved items to your current folder, because the old one could not be found on this device",
            undefined,
            true,
          )}
      >
        Two lines, closable
      </Button>
    </div>
    <div class="gallery-row">
      <button
        type="button"
        id="tooltip-target"
        class="gallery-chip type-label-large bg-surface-container-high"
        {@attach tooltip("Plain tooltip")}
      >
        Hover or focus me
      </button>
      <IconButton variant="outlined" title="Edit" id="tooltip-icon">
        <Icon name="edit" />
      </IconButton>
    </div>
  </section>

  <section class="gallery-section" id="indicators">
    <h2 class="type-headline-small">Loading and progress</h2>
    <div class="gallery-row">
      <LoadingIndicator />
      <LoadingIndicator contained />
      <LoadingIndicator size={24} />
      <LoadingIndicator size={96} aria-label="Getting your device ready" />
      <Button variant="tonal" disabled><LoadingIndicator size={24} />Waiting…</Button>
    </div>
    <div class="gallery-stack">
      <ProgressIndicator value={0} aria-label="Not started" />
      <ProgressIndicator value={0.004} aria-label="Just started" />
      <ProgressIndicator value={0.35} aria-label="Sending photo.jpg" />
      <ProgressIndicator value={volume} max={100} aria-label="Follows the volume slider" />
      <ProgressIndicator value={1} aria-label="Done" />
      <ProgressIndicator aria-label="Connecting" />
    </div>
    <h2 class="type-headline-small">Badge</h2>
    <div class="gallery-row">
      <Badge aria-label="New" />
      <Badge value={1} aria-label="1 unread" />
      <Badge value={42} aria-label="42 unread" />
      <Badge value={1200} aria-label="More than 999 unread" />
      <Badge><Icon name="mail" /></Badge>
      <Badge value={7}><Icon name="mail" /></Badge>
    </div>
  </section>

  <section class="gallery-section" id="foundations">
    <h2 class="type-headline-small">Type scale</h2>
    <div class="gallery-type">
      {#each typeStyles as style (style)}
        <span class="type-label-small text-on-surface-variant">{style}</span>
        <span class="type-{style} gallery-clip">Quick transfer</span>
        <span class="type-{style}-emphasized gallery-clip">Quick transfer</span>
      {/each}
    </div>
    <!-- Named in full so the stylesheet scanner keeps all 30 utilities. -->
    <p hidden>
      type-display-large type-display-medium type-display-small type-headline-large
      type-headline-medium type-headline-small type-title-large type-title-medium type-title-small
      type-body-large type-body-medium type-body-small type-label-large type-label-medium
      type-label-small type-display-large-emphasized type-display-medium-emphasized
      type-display-small-emphasized type-headline-large-emphasized type-headline-medium-emphasized
      type-headline-small-emphasized type-title-large-emphasized type-title-medium-emphasized
      type-title-small-emphasized type-body-large-emphasized type-body-medium-emphasized
      type-body-small-emphasized type-label-large-emphasized type-label-medium-emphasized
      type-label-small-emphasized
    </p>

    <h2 class="type-headline-small">Colour roles</h2>
    <div class="gallery-colors">
      {#each THEME_COLOR_ROLES as role (role)}
        <div
          class="gallery-color type-label-small"
          style:--_color="var({colorCustomProperty(role)})"
        >
          <span class="gallery-color-chip"></span>
          {toKebab(role)}
        </div>
      {/each}
    </div>

    <h2 class="type-headline-small">Shape</h2>
    <div class="gallery-row">
      {#each corners as corner (corner)}
        <div
          class="gallery-shape type-label-small bg-secondary-container text-on-secondary-container"
          style:border-radius="var(--md-sys-shape-corner-{corner})"
        >
          {corner}
        </div>
      {/each}
    </div>

    <h2 class="type-headline-small">Elevation</h2>
    <div class="gallery-row">
      {#each levels as level (level)}
        <div
          class="gallery-shape type-label-small bg-surface-container-low rounded-medium"
          style:box-shadow="var(--app-shadow-{level})"
        >
          {level}
        </div>
      {/each}
    </div>

    <h2 class="type-headline-small">Spacing, durations, window size classes</h2>
    <p class="type-body-small text-on-surface-variant font-mono">
      {Object.entries(space)
        .map(([key, value]) => `${key} ${value}`)
        .join(" · ")}
    </p>
    <p class="type-body-small text-on-surface-variant font-mono">
      {Object.entries(duration)
        .map(([key, value]) => `${key} ${value}ms`)
        .join(" · ")}
    </p>
    <p class="type-body-small text-on-surface-variant font-mono">
      {Object.entries(windowSizeClass)
        .map(([key, value]) => `${key} ≥${value}`)
        .join(" · ")}
    </p>
    <div class="gallery-row">
      <span class="gallery-chip type-label-large bg-success text-on-success">success</span>
      <span class="gallery-chip type-label-large bg-success-container text-on-success-container">
        success container
      </span>
      <span class="gallery-chip type-label-large bg-error text-on-error">error</span>
      <span class="gallery-chip type-label-large bg-error-container text-on-error-container">
        error container
      </span>
    </div>
  </section>
</main>

<Dialog
  bind:open={dialogOpen}
  headline="Clear this chat?"
  confirmLabel="Clear"
  dismissLabel="Keep"
  onconfirm={() => {
    dialogResult = "confirmed";
    dialogOpen = false;
  }}
  onclose={() => (dialogResult = "dismissed")}
>
  <p>The messages are removed from this device. The other device keeps its copy.</p>
</Dialog>

<Dialog
  bind:open={iconDialogOpen}
  icon="delete"
  headline="Delete this conversation?"
  role="alertdialog"
  confirmLabel="Delete"
  onconfirm={() => {
    dialogResult = "deleted";
    iconDialogOpen = false;
  }}
  onclose={() => (dialogResult = "dismissed")}
>
  <p>This cannot be undone.</p>
</Dialog>

<Dialog
  bind:open={formDialogOpen}
  headline="Device settings"
  confirmLabel="Save"
  confirmDisabled={filledName.trim() === ""}
  onconfirm={() => {
    dialogResult = `saved ${filledName}`;
    formDialogOpen = false;
  }}
  onclose={() => (dialogResult = "dismissed")}
>
  <div class="gallery-stack">
    <TextField label="Device name" bind:value={filledName} autofocus />
    <label class="gallery-control">
      Receive from this device
      <Switch bind:checked={wifi} aria-label="Receive from this device" />
    </label>
    <Button variant="outlined" onclick={(event) => menu.openAt(event.currentTarget, sortEntries())}>
      A menu inside the dialog
    </Button>
    <Button variant="outlined" id="nested-dialog" onclick={() => (iconDialogOpen = true)}>
      A dialog above the dialog
    </Button>
  </div>
</Dialog>

<Dialog bind:open={longDialogOpen} headline="Release notes">
  {#each Array.from({ length: 24 }, (_, index) => index + 1) as line (line)}
    <p>{line}. A long body scrolls while the headline and the actions stay in view.</p>
  {/each}
  {#snippet actions({ close })}
    <Button variant="text" onclick={close}>Close</Button>
  {/snippet}
</Dialog>

{#if mountedDialog}
  <Dialog
    bind:open={mountedDialogOpen}
    headline="Mounted for this opening"
    confirmLabel="Save"
    onconfirm={() => {
      dialogResult = "saved, then unmounted";
      mountedDialogOpen = false;
      mountedDialog = false;
    }}
    onclose={() => (mountedDialog = false)}
  >
    <p>The owner removes the whole component as soon as it has an answer.</p>
  </Dialog>
{/if}

<Overlay
  bind:open={drawerOpen}
  placement="start"
  aria-label="Conversations"
  class="gallery-drawer bg-surface-container-low shadow-level1"
>
  {#snippet children({ close })}
    <div class="gallery-sheet-content">
      <h2 class="type-title-large">Conversations</h2>
      <ListItem position="only" selected onclick={close}>Pixel 9</ListItem>
      <Button variant="text" onclick={close}>Close</Button>
    </div>
  {/snippet}
</Overlay>

<Overlay
  bind:open={sheetOpen}
  placement="end"
  aria-label="Details"
  class="gallery-sheet bg-surface-container-low shadow-level1"
>
  {#snippet children({ close })}
    <div class="gallery-sheet-content">
      <h2 class="type-title-large">Details</h2>
      <p class="type-body-medium text-on-surface-variant">A modal side sheet.</p>
      <Button variant="text" onclick={close}>Close</Button>
    </div>
  {/snippet}
</Overlay>

<Overlay
  bind:open={viewerOpen}
  placement="fullscreen"
  scrim={false}
  aria-label="Viewer"
  class="bg-surface-container-lowest"
>
  {#snippet children({ close })}
    <div class="gallery-viewer">
      <p class="type-headline-medium">A full-window layer</p>
      <IconButton variant="tonal" title="Close" onclick={close}><Icon name="close" /></IconButton>
    </div>
  {/snippet}
</Overlay>

<ContextMenu />
<Snackbar
  message={snackbarMessage}
  seq={snackbarSeq}
  actionLabel={snackbarAction}
  closable={snackbarClosable}
  bind:visible={snackbarVisible}
/>

<style>
  .gallery {
    min-block-size: 100%;
  }
  /* Sticky from the medium window size class up; set in the markup. */
  .gallery-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--md-sys-measurement-space200);
    padding: var(--md-sys-measurement-space150) var(--md-spec-layout-margin-compact);
  }
  .gallery-title {
    flex: 1;
    min-inline-size: var(--md-spec-dialog-container-min-width);
  }
  .gallery-title h1,
  .gallery-title p,
  .gallery-section p,
  .gallery-section h2,
  .gallery-section h3 {
    margin: 0;
  }
  .gallery-control {
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--md-sys-measurement-space150);
  }
  .gallery-swatches {
    display: flex;
    flex-wrap: wrap;
    gap: var(--md-sys-measurement-space50);
  }
  .gallery-seed {
    inline-size: var(--md-sys-measurement-space300);
    block-size: var(--md-sys-measurement-space300);
    padding: 0;
    border: var(--md-comp-switch-track-outline-width) solid transparent;
    border-radius: var(--md-sys-shape-corner-full);
    cursor: pointer;
  }
  .gallery-seed-selected {
    border-color: var(--md-sys-color-on-surface);
  }

  .gallery-section {
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space200);
    max-inline-size: var(--app-content-max-width);
    margin-inline: auto;
    /* Clear of the sticky header when the URL scrolls to a section. */
    scroll-margin-block-start: calc(2 * var(--md-sys-measurement-space900));
    padding: var(--md-sys-measurement-space300) var(--md-spec-layout-margin-compact);
  }
  .gallery-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--md-sys-measurement-space150);
  }
  .gallery-row-end {
    align-items: flex-end;
  }
  .gallery-row-stretch {
    align-items: stretch;
    block-size: var(--md-sys-measurement-space600);
  }
  .gallery-row-stretch span {
    align-self: center;
  }
  .gallery-stack {
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space200);
  }
  .gallery-grid {
    display: grid;
    grid-template-columns: repeat(
      auto-fill,
      minmax(min(100%, var(--md-spec-dialog-container-min-width)), 1fr)
    );
    gap: var(--md-sys-measurement-space200) var(--md-sys-measurement-space150);
    align-items: start;
  }
  .gallery-list {
    display: flex;
    flex-direction: column;
    gap: var(--md-comp-list-segmented-gap);
    padding: var(--md-sys-measurement-space100);
    border-radius: var(--md-sys-shape-corner-extra-large);
  }
  .gallery-avatar {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: var(--md-comp-list-list-item-leading-avatar-size);
    block-size: var(--md-comp-list-list-item-leading-avatar-size);
    border-radius: var(--md-sys-shape-corner-full);
    background-color: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }
  .gallery-context {
    padding: var(--md-sys-measurement-space150) var(--md-sys-measurement-space300);
    border: var(--md-comp-divider-thickness) dashed var(--md-sys-color-outline);
    border-radius: var(--md-sys-shape-corner-medium);
  }
  .gallery-chip {
    display: inline-flex;
    align-items: center;
    min-block-size: var(--md-comp-button-xsmall-container-height);
    padding-inline: var(--md-sys-measurement-space150);
    border: 0;
    border-radius: var(--md-sys-shape-corner-small);
    color: inherit;
  }
  button.gallery-chip {
    color: var(--md-sys-color-on-surface);
    cursor: pointer;
  }

  .gallery-type {
    display: grid;
    grid-template-columns: max-content 1fr 1fr;
    gap: var(--md-sys-measurement-space100) var(--md-sys-measurement-space200);
    align-items: baseline;
  }
  .gallery-clip {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .gallery-colors {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(var(--md-sys-measurement-space900), 1fr));
    gap: var(--md-sys-measurement-space100);
  }
  .gallery-color {
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space50);
    overflow-wrap: anywhere;
  }
  .gallery-color-chip {
    block-size: var(--md-sys-measurement-space500);
    border: var(--md-comp-divider-thickness) solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-sys-shape-corner-small);
    background-color: var(--_color);
  }
  .gallery-shape {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    inline-size: var(--md-sys-measurement-space900);
    block-size: var(--md-sys-measurement-space900);
    text-align: center;
  }

  :global(.gallery-drawer) {
    inline-size: min(var(--md-comp-navigation-drawer-container-width), 86%);
    border-start-end-radius: var(--md-sys-shape-corner-large);
    border-end-end-radius: var(--md-sys-shape-corner-large);
  }
  :global(.gallery-sheet) {
    inline-size: min(var(--md-spec-side-sheet-max-width), 86%);
    border-start-start-radius: var(--md-sys-shape-corner-large);
    border-end-start-radius: var(--md-sys-shape-corner-large);
  }
  .gallery-sheet-content {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--md-sys-measurement-space200);
    padding: var(--md-spec-layout-margin);
  }
  .gallery-sheet-content h2 {
    margin: 0;
  }
  .gallery-viewer {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--md-sys-measurement-space300);
    block-size: 100%;
  }
  .gallery-viewer p {
    margin: 0;
  }
</style>
