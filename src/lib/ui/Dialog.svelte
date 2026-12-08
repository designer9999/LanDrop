<!--
  Material 3 basic dialog (Components/Dialogs.txt, token set "Dialog - Basic"
  and "Basic dialog measurements").

  Surface-container-high, extra-large corners, level 3, 280–560dp wide, 24dp
  padding. Headline in headline-small, supporting text in body-medium,
  actions as text buttons 8dp apart, 24dp under the body. With an icon the
  header is centred.

  Built on Overlay: scrim, focus trap, inert background, Escape, focus restore
  and the enter/exit motion come from there. Enter confirms unless focus is on
  a button, link, select or multi-line field. Once the dialog is closing
  neither action runs.
-->
<script lang="ts">
  import type { Snippet } from "svelte";
  import Button from "./Button.svelte";
  import Icon from "./Icon.svelte";
  import Overlay from "./Overlay.svelte";

  interface Props {
    open: boolean;
    headline?: string;
    /** Icon shown above the headline. */
    icon?: string;
    id?: string;
    /** After the dialog was dismissed (Escape, the scrim or the dismiss action). */
    onclose?: () => void;
    onconfirm?: () => void;
    confirmLabel?: string;
    dismissLabel?: string;
    confirmDisabled?: boolean;
    /** Escape and a click outside dismiss the dialog. */
    dismissible?: boolean;
    /** `alertdialog` for a message that interrupts and needs an answer. */
    role?: "dialog" | "alertdialog";
    /** Replaces the two default actions. `close` dismisses the dialog. */
    actions?: Snippet<[{ close: () => void }]>;
    children: Snippet;
  }

  const uid = $props.id();

  let {
    open = $bindable(false),
    headline,
    icon,
    id = uid,
    onclose,
    onconfirm,
    confirmLabel = "Confirm",
    dismissLabel = "Cancel",
    confirmDisabled = false,
    dismissible = true,
    role = "dialog",
    actions,
    children: content,
  }: Props = $props();

  const headlineId = $derived(`${id}-headline`);
  const bodyId = $derived(`${id}-body`);

  function handleKeydown(event: KeyboardEvent, closing: boolean) {
    if (event.key !== "Enter" || confirmDisabled || closing || actions) return;
    if (event.isComposing) return;
    if ((event.target as HTMLElement | null)?.closest("textarea, button, a, select")) return;
    event.preventDefault();
    onconfirm?.();
  }
</script>

<Overlay
  bind:open
  {role}
  {dismissible}
  {onclose}
  aria-labelledby={headline ? headlineId : undefined}
  aria-describedby={bodyId}
  class="dialog-surface flex flex-col bg-surface-container-high text-on-surface rounded-extra-large shadow-level3"
>
  {#snippet children({ close, closing })}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="dialog" {id} onkeydown={(event) => handleKeydown(event, closing)}>
      {#if icon || headline}
        <header class="dialog-header" class:dialog-header-centered={!!icon}>
          {#if icon}<span class="dialog-icon"><Icon name={icon} /></span>{/if}
          {#if headline}<h2 id={headlineId} class="dialog-headline">{headline}</h2>{/if}
        </header>
      {/if}
      <div id={bodyId} class="dialog-body">
        {@render content()}
      </div>
      <footer class="dialog-actions">
        {#if actions}
          {@render actions({ close })}
        {:else}
          <Button variant="text" onclick={close}>{dismissLabel}</Button>
          <Button
            variant="text"
            disabled={confirmDisabled}
            onclick={() => {
              // A closing dialog has already been answered "no".
              if (!closing) onconfirm?.();
            }}
          >
            {confirmLabel}
          </Button>
        {/if}
      </footer>
    </div>
  {/snippet}
</Overlay>

<style>
  /* The surface belongs to Overlay; only its size is set here. */
  :global(.dialog-surface) {
    inline-size: 100%;
    min-inline-size: min(var(--md-spec-dialog-container-min-width), 100%);
    max-inline-size: var(--md-spec-dialog-container-max-width);
  }
  .dialog {
    display: flex;
    flex-direction: column;
    min-block-size: 0;
    padding: var(--md-spec-dialog-padding);
  }
  .dialog-header {
    display: flex;
    flex-direction: column;
    gap: var(--md-spec-dialog-padding-between-icon-and-title);
    padding-block-end: var(--md-spec-dialog-padding-between-title-and-body);
  }
  .dialog-header-centered {
    align-items: center;
    text-align: center;
  }
  .dialog-icon {
    display: inline-flex;
    color: var(--md-sys-color-secondary);
  }
  .dialog-headline {
    margin: 0;
    color: var(--md-sys-color-on-surface);
    font: var(--md-sys-typescale-headline-small);
    letter-spacing: var(--md-sys-typescale-headline-small-tracking);
  }
  /* A long body scrolls; the headline and the actions stay in view. The
     scrolling box starts half a small line early, so the floating label of a
     text field at the top of the body is not cut off. */
  .dialog-body {
    --_overhang: calc(var(--md-sys-typescale-body-small-line-height) / 2);
    min-block-size: 0;
    margin-block-start: calc(-1 * var(--_overhang));
    padding-block-start: var(--_overhang);
    overflow-y: auto;
    color: var(--md-sys-color-on-surface-variant);
    font: var(--md-sys-typescale-body-medium);
    letter-spacing: var(--md-sys-typescale-body-medium-tracking);
  }
  .dialog-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--md-spec-dialog-padding-between-buttons);
    padding-block-start: var(--md-spec-dialog-padding-between-body-and-actions);
  }
</style>
