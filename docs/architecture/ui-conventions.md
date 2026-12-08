# UI conventions

How LanDrop's interface is built and what new interface work must follow: the Material
3 reference, who owns which concern, the rules for components, and the custom title
bar.

## Material 3 reference

The design reference is `C:\Users\konoba\Downloads\M3-Design`, an offline text copy of
m3.material.io captured on 2026-11-03 (site content version 2026-10-13). Each file is
one page of the site; component files include the Overview, Specs, Guidelines and
Accessibility tabs with their token and measurement tables. It is organised as
`Components/`, `Foundations/`, `Styles/` (colour, elevation, icons, motion, shape,
spacing, typography) and `Develop/`.

It supersedes two earlier references, which must not be used for new work:

- `C:\Users\konoba\Downloads\Material 3 Design System`, the folder this document named
  until December 2026;
- the in-repo `m3 Expressive/` digest (git-ignored), which contradicts the captured
  site in places.

The reference is a development input on the owner's machine. The application builds
and runs without it, and nothing in the build reads it.

LanDrop implements Material 3 with its own Svelte components and the
`@material/material-color-utilities` package. It does not add a second widget library:
that would bring another theme, accessibility model and component API to maintain.
(Google's Material Web components were in maintenance mode when last checked on
September 11, 2026.)

## Decisions for the design system

These were fixed in the [December 2026 modernization plan](../design/2026-12-08-modernization-plan.md).
The token pipeline they refer to is that plan's design-system phase; until it lands,
existing components still contain literal values, and new work should not add more.

| Topic | Convention |
| --- | --- |
| Source of values | Durations, easings, font sizes, radii and colours come from generated design tokens that reproduce the Material tables, not from literals in components. A test will enforce it |
| Type | The variable-font context. The app ships Roboto Flex (and Roboto Mono for code); tracking is 0 and the emphasized label and title weight is 600 |
| Motion, components | The expressive spring scheme |
| Motion, enter and exit transitions | Easing plus duration, as the Material motion pages prescribe for transitions |
| Icons | Material Symbols (rounded), used for interface actions only; the app icon is a separate identity asset (see [icons](../release/icons.md)) |

## Ownership

| Concern | Owner | Convention |
| --- | --- | --- |
| Dynamic colour | The theme module (`src/lib/theme/`) | Generate the semantic colour roles once and consume them as `--md-sys-color-*` CSS variables |
| Global theme, focus ring, reduced motion | The global stylesheet (`src/app.css`) | Shared behaviour lives here, not repeated per feature |
| Actions | `Button`, `IconButton` | Reuse for recurring actions; every icon-only action has an accessible name |
| Input and selection | `TextField`, `Switch`, `Slider` | Interaction behaviour stays inside the primitive |
| Confirmation | `Dialog` | Button semantics, Escape dismissal, focus management, explicit action labels |
| Menus | `ContextMenu` | Context actions such as the per-message menu |
| Feedback | `Snackbar` | Temporary action feedback; a persistent failure is also shown beside the affected feature |
| Device selection | `PeerChip` | Compact avatar with a selected state; the route is in its tooltip, accessible name and the device settings |
| Route labels | The shared peer utilities | One description of LAN and Tailscale routes for chips, conversations and settings |

The primitives currently live in `src/lib/ui/`. They are being rebuilt against the
reference in the design-system phase; the component names above are the stable part.

## Rules for new work

**Colour.** Use semantic surface/on-surface and container/on-container pairs. Colour
alone must never distinguish LAN from Tailscale or online from offline; a route always
has a text description.

**Identity.** A device keeps one identity when its route changes. It must not become a
second chip because it has two addresses.

**Semantics and keyboard.** Use native buttons for actions and `aria-pressed` for toggle
selection where appropriate. Keyboard focus is always visible. Enter on a Cancel button
cancels; it does not confirm the dialog. A modal keeps focus inside and returns it to
its trigger on close. Do not add accessibility suppressions to avoid implementing the
intended interaction.

**Targets.** Distinguish the visible container from the interaction target. Material
describes small visible containers with 48dp targets; a compact visual does not justify
a smaller hit area on touch and coarse-pointer devices.

**Motion.** Use the motion tokens and honour `prefers-reduced-motion`; the global
stylesheet already collapses animations and transitions when it is set.

**Spacing and reuse.** Use the reference's spacing scale to organise layout rather than
ad hoc padding. Extract a shared component when behaviour and layout repeat, not
because two elements share a colour.

**Shell surfaces.** Material governs LanDrop's own window. Operating-system surfaces
(Windows notifications, the installer, the tray) follow the platform's conventions;
see [Windows notifications](windows-notifications.md).

## Window and layout

The desktop window is created without native decorations and with a transparent
background, at 520 x 720 by default and never smaller than 420 x 550. The app draws
its own title bar and, on Windows, can apply a translucent backdrop behind its
surfaces.

At a window width of 760 px or more the conversation list sits beside the chat;
below that it becomes a drawer opened from the title bar.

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

- it ignores everything but the primary button;
- it returns early when the press started on an interactive element: `button`,
  `input`, `a`, `[role='button']`, a peer chip, or anything marked `.no-drag`;
- `event.detail === 2` toggles maximize/restore;
- any other press starts a native window drag, which hands the gesture to the operating
  system immediately.

There is no timer and no drag-region attribute. New interactive content placed in the
title bar must either be one of the element types above or carry `.no-drag`, or
pressing it will drag the window.

The title bar shows **Minimize** and **Close** buttons; maximize is the double-click
gesture. Close hides the window rather than quitting, and the app stays available from
the tray.

The window calls need these permissions in the window's capability, and all four are
granted: `core:window:allow-start-dragging`, `core:window:allow-minimize`,
`core:window:allow-toggle-maximize` and `core:window:allow-close` (plus show, hide,
unminimize and set-focus for tray and notification activation).

## Verification

Check interface changes at the minimum window size (420 x 550), the default size
(520 x 720) and a wide window on both sides of the 760 px breakpoint. Cover keyboard
navigation, light and dark themes, long device names, horizontal peer overflow, no
peers, one peer, a peer with both routes, an offline selected conversation, and
discovery failure.

Browser checks with a mocked bridge validate frontend behaviour only. Native WebView
checks are still needed for platform rendering, the title bar gestures, the window
buttons, clipboard access and file dialogs.
