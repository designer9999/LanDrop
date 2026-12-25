# UI conventions

How LanDrop's interface is built and what new interface work must follow: the Material
3 reference, the design-system tokens and how they reach a component, the utilities and
primitives, the layer model, motion, colour, accessibility, the custom title bar, and
how to check a change visually. The code layout around these is in
[frontend.md](frontend.md).

## Material 3 reference

The design reference is `C:\Users\konoba\Downloads\M3-Design`, the owner's offline
text copy of m3.material.io captured on 2026-11-03 (site content version 2026-10-13).
Each file is one page of the site; component files include the Overview, Specs,
Guidelines and Accessibility tabs with their token and measurement tables. It is
organised as `Components/`, `Foundations/`, `Styles/` (colour, elevation, icons,
motion, shape, spacing, typography) and `Develop/`. It is the single source of truth:
the older `C:\Users\konoba\Downloads\Material 3 Design System` folder and the in-repo
`m3 Expressive/` digest (git-ignored) contradict it in places and must not be used.

The reference is a development input on the owner's machine. The application builds
and runs without it; only one test reads it (see below).

LanDrop implements Material 3 with its own Svelte components and the
`@material/material-color-utilities` package. It does not add a second widget library:
that would bring another theme, accessibility model and component API to maintain.

## Tokens

Every visual value — duration, easing, spring, shape, type, spacing, state-layer
opacity, elevation, z-index, shadow, breakpoint — is written once, in
`src/lib/design/tokens.ts`, in three parts:

1. **Material tokens**, copied verbatim from the reference. Each table names the page
   it was read from.
2. **Documented values without a token name**, from the reference's measurement
   tables and prose (target size, scrim opacity, icon weight and grade).
3. **App-level tokens** that Material leaves to the product: the stacking layers,
   shadow recipes, entering distances, the record pulse, chat-bubble values, the
   success and avatar colours.

`src/lib/design/tokens.css` is generated from it with `pnpm tokens` and must never be
edited by hand. Its custom properties say where a value comes from:

| Prefix | Meaning |
| --- | --- |
| `--md-sys-*`, `--md-ref-*`, `--md-comp-*` | A token named in the Material documentation |
| `--md-spec-*` | A documented value that has no token name |
| `--app-*` | An app-level token |

Colour roles are dynamic: the theme module (`src/lib/theme/`) generates every
Material colour role, including the fixed variants, from the seed colour, scheme
variant and light or dark, and sets them as `--md-sys-color-*` on the document.
`tokens.css` carries the default scheme's roles only as fallbacks for the first paint.

Three tests keep this honest:

- `tokens.test.ts` fails when `tokens.css` and the generator disagree.
- `token-usage.test.ts` rejects any raw duration, easing, font size, weight or
  tracking, corner radius, colour, z-index or shadow anywhere in `src/` outside the
  generated file, including Tailwind arbitrary values such as `rounded-[10px]`.
- `tokens.docs.test.ts` re-reads the reference and compares every Material value in
  `tokens.ts` with its page. It runs only where the reference exists (the path above,
  or `M3_DOCS_DIR`), and is skipped elsewhere.

## Tailwind and utilities

`src/app.css` maps Tailwind's theme onto the tokens and clears every default scale, so
a class outside the Material scales (`rounded-2xl`, `text-lg`, `bg-red-500`,
`shadow-md`, `ease-in`) compiles to nothing. Colour utilities name roles
(`bg-surface-container`, `text-on-surface-variant`); radius, shadow, type and
breakpoint utilities name Material steps.

Composite utilities pair values so that no component pairs them by hand:

| Utility | For |
| --- | --- |
| `spring-{fast,default,slow}-{spatial,effects}` | A component's own state change; use with a transition property list. Spatial for position, size, rotation and corner radius; effects for colour and opacity |
| `easing-{emphasized,standard}[-decelerate,-accelerate]` | Something entering or leaving the screen, with its suggested duration |
| `type-<style>`, `type-<style>-emphasized` | All 30 type styles: font, size, line height, weight and tracking together |
| `state-layer` | The hover, focus and pressed overlay in the content colour |
| `focus-ring-inner` | The focus indicator inside the edge, for items that fill their container |
| `touch-target` | A 48 px target around a smaller positioned control |
| `scrim` | The scrim behind a modal layer |
| `layer-{raised,overlay,menu,snackbar,tooltip}` | Stacking order |
| `enter-rise`, `enter-fade` | Something small appearing in place |
| `inset-tint`, `media-veil` | A block set into a coloured container; text or an icon over a picture |

In a scoped style block, use the paired custom properties as one value:
`animation: name var(--app-motion-emphasized-decelerate)` or
`transition: opacity var(--app-motion-spring-fast-effects)`.

## Primitives

Shared components live in `src/lib/ui/`. Each is built to its component's Specs tab
and names the token sets it follows in its header comment.

| Primitive | Use |
| --- | --- |
| `Button` | Elevated, filled, tonal, outlined and text styles, the sizes, and the press morph; `error` for destructive actions |
| `IconButton` | 40 px container in a 48 px target; standard, filled, tonal and outlined; toggle with `selected` (sets `aria-pressed`). `title` or `aria-label` is required by its type |
| `TextField` | Outlined text field |
| `SearchField` | Device, recipient, message and settings search with one clear action and live count |
| `EditDialog` | Explicit save with validation, discard protection and inline failure |
| `ColorSwatches` | Even rows of labelled choices with one Tab stop and arrow keys |
| `Switch`, `Slider` | Selection and continuous values |
| `Dialog` | Basic dialog with text actions, built on `Overlay` |
| `Overlay` | Every modal layer: dialogs, drawers, sheets, viewers, previews |
| `ContextMenu` | The one menu, driven by `menu-state`; used for message menus and overflow menus |
| `Snackbar` | Temporary feedback; a message with an action stays until it is used or dismissed |
| `Tooltip` | Plain tooltips, attached with `tooltip()`; `IconButton` shows its `title` this way |
| `Card`, `ListItem`, `Divider`, `Badge`, `Icon` | Containers, rows, separators, counts and Material Symbols |
| `LoadingIndicator`, `ProgressIndicator` | A short wait of unknown length; longer or measurable work |

Feature components (`src/features/`) compose these. Extract a new shared component
when behaviour and layout repeat, not because two elements share a colour.

## Layers

| Layer | z-index token | Holds |
| --- | --- | --- |
| `raised` | 100 | In-flow chrome over scrolling content: headers, the jump-to-latest button |
| `overlay` | 900 | Modal layers |
| `menu` | 1000 | Menus, which may open from inside a modal layer |
| `snackbar` | 1100 | Snackbars, above every modal layer |
| `tooltip` | 1200 | Tooltips |

Everything that covers the window is moved to the end of `<body>` while it is mounted,
so it is never clipped or made inert by the component that declared it, and layers of
one kind stack in the order they opened.

`Overlay` is the one implementation of a modal layer: scrim, stacking, focus trap,
Escape, focus restore and the enter and exit motion. While a modal layer is open,
everything else in `<body>` is inert except floating layers (menus, snackbars and
tooltips, marked `data-floating-layer`), which may belong to the layer on top. An open
layer carries `data-modal-layer`, which global shortcuts check before acting. A layer
that is closed plays its exit and stays in the way for 300 ms, inert, so that the
second half of a double click or another Escape does nothing to the page behind.

## Motion

- **Springs for components.** A component's own state change (a press morph, a toggle,
  a hover) uses the expressive spring scheme: spatial springs, which may overshoot,
  for position, size and shape; effects springs, which never do, for colour and
  opacity. On the web each spring is the cubic-bezier curve and duration the reference
  gives for it.
- **Shapes morph between real radii.** `md.sys.shape.corner.full` renders as 9999px,
  a stand-in for corners that never animate. A spatial spring overshoots by a share
  of the distance it travels (the fast spring by about 9%), so from 9999px to a 12px
  corner the radius dips some 900px below zero, is drawn square, and snaps back; the
  other way, the shape jumps in the first frame. An element whose corners morph is
  fully rounded at half its height, computed from its size token
  (`calc(var(--_height) / 2)`, as in `Button`, `IconButton`, `PeerAvatar`, the swatches),
  and the overshoot is a pixel of bounce. The same goes for anything on a spatial
  spring: keep the ends close enough that the overshoot cannot cross a bound (a size
  below zero, a width that reflows its neighbours). Transitions name their properties;
  `transition: all` and corner morphs from `full` fail the token-usage test (see
  `fullCornerPx` in `tokens.ts`).
- **Selection marks fade in.** A ring or check that marks a choice is always drawn and
  hidden until chosen: it fades and grows from `--app-selection-mark-enter-scale` on the
  fast effects spring, and a ring's corner follows its swatch's on the swatch's spring.
  Deselecting reverses it.
- **Transition pairs for enter and exit.** Something entering or leaving the screen
  uses an easing with its suggested duration, except where that would keep a person
  waiting: what a click opens, or uncovers, has to be readable within 100 ms. So a
  layer or menu enters on the last 100 ms of emphasized-decelerate: its first frame,
  which stays on screen until the graphics process has started the animation, is 95%
  open (`enter-layer` in `tokens.ts`). A dialog or drawer leaves in 100 ms on
  emphasized easing, most of it in the first half (`exit-layer`). A centred surface
  expands downward; a sheet slides from its edge.
- **Pages do not fade in.** Settings, a conversation, an empty state or a search field
  is there in the first frame; a fade would only keep it from being read. For the same
  reason the viewer is out of sight at once when it is closed, and so is the drawer when
  a conversation is chosen in it.
- **Reduced motion keeps fades.** With `prefers-reduced-motion`, spatial springs take
  the effects curves (no overshoot), entering distances become zero and every overlay
  placement only fades. Sliding, scaling and morphing go; fades stay, so state
  changes remain visible. A scroll started from script asks `smoothScroll()` instead
  of animating unconditionally.

## Colour, type and icons

- **Palette.** New installs start on Material's default **Tonal Spot** scheme variant
  from the default seed; the expressive variant shifted secondary colours to green
  inside a purple app. A saved choice is kept. The theme lives in the WebView's
  `localStorage`, and a boot script paints the saved roles before the bundle loads.
- **Roles.** Use surface/on-surface and container/on-container pairs. Colour alone must
  never distinguish LAN from Tailscale or online from offline; a route always has a
  text description. Colour presets have names for screen readers and tooltips.
- **Type.** Roboto Flex (variable) for everything, Roboto Mono for code. Tracking is 0
  and the emphasized label and title weight is 600, the reference's variable-font
  context.
- **Icons.** Material Symbols Rounded, a variable font: fill, grade and optical size are
  set from the tokens, and the optical size follows the icon's size. Icons are for
  interface actions only; the app icon is a separate identity asset (see
  [icons](../release/icons.md)). A production build cuts the font down to the icons the
  source names (`src/lib/design/icon-font.ts`): 80 KB instead of 5.4 MB, which took a
  quarter of a second to load. Write an icon's name out as one string, wherever it goes
  from there; a name put together at run time would be missing from the build. A test
  compares every icon with the whole font.

## Accessibility

- **Targets.** Distinguish the visible container from the interaction target: a
  control has at least a 48 px target even where its container is smaller
  (`touch-target`, `IconButton`, `Switch`). Menu items are 44 px tall with a fine
  pointer and 48 px on touch screens, as the menu spec allows. Swatch grids and other
  dense controls reflow before targets would overlap.
- **Names and states.** Every icon-only button, switch and colour swatch has an
  accessible name. Use native buttons for actions, `aria-pressed` for toggles and
  `aria-expanded` for disclosure. Do not add accessibility suppressions to avoid
  implementing the intended interaction.
- **Focus.** Keyboard focus is always visible. A modal keeps focus inside and returns
  it to its trigger on close. In an ordinary dialog, Enter can submit a single-line
  field. Destructive confirmations require explicit activation of their action.
  Focus starts on the safe action in a destructive dialog.
- **Roving focus.** The message list is one Tab stop. The arrow keys, Home, End and
  Page Up/Down (eight messages) move between messages; Tab walks the controls of the
  focused message and then leaves the list. Search, reveal and jump-to-latest reach
  messages outside the render window.
- **Contrast.** Meta text uses full-contrast roles; avatar colours are chosen to stay
  readable on their container.

## Identity and shell surfaces

A device keeps one identity when its route changes; it must not become a second chip
because it has two addresses. Material governs LanDrop's own window. Operating-system
surfaces (Windows notifications, the installer, the tray, Android system bars) follow
the platform's conventions; see [Windows notifications](windows-notifications.md) and
[Android](android.md#window-and-system-bars).

## Window and layout

The desktop window is created without native decorations and with a transparent
background, at 520 x 720 by default and never smaller than 420 x 550. The app draws
its own title bar and, on Windows, can apply a translucent backdrop behind its
surfaces.

Layout follows Material's window size classes. Compact and medium windows (below
840 px) show either the device list or the conversation. In a desktop chat the
title bar hosts the recipient, other online devices that fit, search, conversation
actions and the window controls. The drawer lists all devices. On phones, Back
returns to the list. From the expanded class (840 px) the list and conversation
sit side by side. Settings use the same breakpoint for categories and detail.
The welcome view takes the entire content area when there is no conversation.

The shared spacing step in `app.css` maps to `space50` (4 dp). Use named component
tokens for component measurements. Keyboard commands in `lib/ui/commands.ts`
drive both key handling and shortcut help. See the [interaction audit](../design/2026-12-12-ux-audit.md)
for the screen inventory and decision record.

## Custom title bar

Without native decorations the app must provide window dragging, maximize/restore and
the window buttons itself.

**What does not work**

- `data-tauri-drag-region` handles dragging only. It applies to the exact element, not
  its children, and double-click restore from the maximized state is unreliable.
- Delaying the drag with a timer so a double-click can be detected first makes dragging
  feel laggy.

**What LanDrop does**

One `mousedown` handler on the title bar uses the browser's own click counter:

- it does nothing on Android and for anything but the primary button;
- it returns early when the press started on an interactive element: `button`,
  `input`, `a`, `[role='button']`, or anything marked `data-no-drag`;
- `event.detail === 2` toggles maximize/restore;
- any other press starts a native window drag, which hands the gesture to the operating
  system immediately.

There is no timer and no drag-region attribute. New interactive content placed in the
title bar must either be one of the element types above or carry `data-no-drag`, or
pressing it will drag the window.

The title bar shows **Minimize** and **Close to tray**.
Double-clicking the empty area maximizes or restores the window. Close hides the window.
Choose **Quit** from the tray to exit.

The window calls need these permissions in the window's capability, and all four are
granted: `core:window:allow-start-dragging`, `core:window:allow-minimize`,
`core:window:allow-toggle-maximize` and `core:window:allow-close` (plus show, hide,
unminimize and set-focus for tray and notification activation).

## Checking a change visually

Two development-only pages run in a browser on the Vite server (`pnpm dev`, then
`http://localhost:1430/`). Neither is in a production build.

- **`?gallery`** shows every primitive in every variant, size and state. Add
  `scheme=light|dark`, `seed=<hex>` and `variant=<id>`.
- **`?demo`** runs the real app on a made-up backend with seeded conversations that
  cover every message kind and state, reaching each scene through the app's own
  startup, state and clicks. Its URL parameters (listed in `src/dev/demo/scene.ts`)
  choose the screen, the conversation, what is open on top, the scroll position,
  theme, seed, variant and Mica; `scene=large` adds ten thousand older messages, and
  `frame=compact|min|wide|<w>x<h>` shows the app in a frame of that window size. The
  parameters are listed in [CONTRIBUTING.md](../../CONTRIBUTING.md#development-only-pages).

Check interface changes at the minimum (420 x 550), default (520 x 720) and wide
frames, in light and dark, with keyboard navigation, long device names, many devices,
none, one with both routes, an offline conversation and discovery failure.

The demo validates frontend behaviour and appearance only. Native WebView checks are
still needed for platform rendering, the title bar gestures, the window buttons,
clipboard access, file dialogs and microphone capture.
