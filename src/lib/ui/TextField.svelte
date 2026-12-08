<!--
  Material 3 outlined text field (Components/Text-Fields.txt, token set
  "Text field - Outlined" and "Outlined text field measurements").

  56dp container with extra-small corners. Outline: 1dp outline, on-surface
  when hovered, 3dp primary when focused, error when invalid. The label rests
  on the input line in body-large and moves into a notch in the outline, in
  body-small, once the field is focused or populated. Supporting text sits
  4dp below and is announced as the field's description. Disabled: outline at
  12%, every text and icon at 38%.

  The notch is a real gap in the outline (a fieldset legend), so the field
  works on any background.
-->
<script lang="ts">
  import type { FullAutoFill, HTMLInputAttributes } from "svelte/elements";
  import Icon from "./Icon.svelte";

  interface Props {
    value?: string;
    label?: string;
    placeholder?: string;
    supportingText?: string;
    error?: boolean;
    disabled?: boolean;
    readonly?: boolean;
    required?: boolean;
    type?: string;
    multiline?: boolean;
    rows?: number;
    leadingIcon?: string;
    trailingIcon?: string;
    mono?: boolean;
    id?: string;
    name?: string;
    autocomplete?: FullAutoFill;
    inputmode?: HTMLInputAttributes["inputmode"];
    maxlength?: number;
    spellcheck?: boolean;
    /** Take focus when the field appears, also inside a dialog. */
    autofocus?: boolean;
    /** The accessible name of a field that shows no label. */
    "aria-label"?: string;
    oninput?: (e: Event) => void;
    onchange?: (e: Event) => void;
    onkeydown?: (e: KeyboardEvent) => void;
    onfocus?: (e: FocusEvent) => void;
    onblur?: (e: FocusEvent) => void;
  }

  const uid = $props.id();

  let {
    value = $bindable(""),
    label = "",
    placeholder = "",
    supportingText = "",
    error = false,
    disabled = false,
    readonly = false,
    required = false,
    type = "text",
    multiline = false,
    rows = 4,
    leadingIcon,
    trailingIcon,
    mono = false,
    id = uid,
    name,
    autocomplete,
    inputmode,
    maxlength,
    spellcheck,
    autofocus = false,
    "aria-label": ariaLabel,
    oninput,
    onchange,
    onkeydown,
    onfocus,
    onblur,
  }: Props = $props();

  let focused = $state(false);
  const populated = $derived(value.length > 0);
  const floating = $derived(focused || populated);
  const supportingId = $derived(`${id}-supporting`);
  // An invalid field shows the error icon unless the caller chose another.
  const trailing = $derived(trailingIcon ?? (error ? "error" : undefined));

  function handleFocus(event: FocusEvent) {
    focused = true;
    onfocus?.(event);
  }
  function handleBlur(event: FocusEvent) {
    focused = false;
    onblur?.(event);
  }
</script>

<div
  class="tf"
  class:tf-focused={focused}
  class:tf-floating={floating}
  class:tf-error={error}
  class:tf-disabled={disabled}
  class:tf-multiline={multiline}
  class:tf-leading={!!leadingIcon}
  class:tf-trailing={!!trailing}
  class:tf-mono={mono}
>
  <div class="tf-field">
    {#if leadingIcon}
      <span class="tf-icon tf-icon-leading"><Icon name={leadingIcon} /></span>
    {/if}

    {#if multiline}
      <textarea
        {id}
        class="tf-input"
        {name}
        {rows}
        {disabled}
        {readonly}
        {required}
        {maxlength}
        {spellcheck}
        {autocomplete}
        placeholder={floating || !label ? placeholder : ""}
        aria-label={label ? undefined : ariaLabel}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={supportingText ? supportingId : undefined}
        data-autofocus={autofocus ? "" : undefined}
        bind:value
        onfocus={handleFocus}
        onblur={handleBlur}
        {oninput}
        {onchange}
        {onkeydown}></textarea>
    {:else}
      <input
        {id}
        class="tf-input"
        {name}
        {type}
        {disabled}
        {readonly}
        {required}
        {maxlength}
        {spellcheck}
        {autocomplete}
        {inputmode}
        placeholder={floating || !label ? placeholder : ""}
        aria-label={label ? undefined : ariaLabel}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={supportingText ? supportingId : undefined}
        data-autofocus={autofocus ? "" : undefined}
        bind:value
        onfocus={handleFocus}
        onblur={handleBlur}
        {oninput}
        {onchange}
        {onkeydown}
      />
    {/if}

    {#if trailing}
      <span class="tf-icon tf-icon-trailing"><Icon name={trailing} /></span>
    {/if}

    {#if label}
      <label class="tf-label" for={id}>{label}</label>
    {/if}

    <!-- The outline. Its legend repeats the label only to size the notch. -->
    <fieldset class="tf-outline" aria-hidden="true">
      <legend class="tf-notch">
        {#if label}<span>{label}</span>{/if}
      </legend>
    </fieldset>
  </div>

  {#if supportingText}
    <p class="tf-supporting" id={supportingId}>{supportingText}</p>
  {/if}
</div>

<style>
  .tf {
    --_outline: var(--md-sys-color-outline);
    --_outline-width: var(--md-comp-outlined-text-field-outline-width);
    --_label: var(--md-sys-color-on-surface-variant);
    --_input: var(--md-sys-color-on-surface);
    --_supporting: var(--md-sys-color-on-surface-variant);
    --_icon: var(--md-sys-color-on-surface-variant);
    --_trailing-icon: var(--md-sys-color-on-surface-variant);
    --_caret: var(--md-sys-color-primary);
    --_padding: var(--md-spec-text-field-padding);
    --_height: var(--md-comp-outlined-text-field-container-height);
    /* Where the label rests: after the leading icon when there is one. */
    --_label-start: var(--_padding);
    /* Vertical room around one line of body-large text in the container. */
    --_block-padding: calc((var(--_height) - var(--md-sys-typescale-body-large-line-height)) / 2);
    position: relative;
  }
  .tf-leading {
    --_label-start: calc(
      var(--md-spec-text-field-padding-with-icons) +
        var(--md-comp-outlined-text-field-leading-icon-size) +
        var(--md-spec-text-field-padding-between-icon-and-text)
    );
  }

  .tf-field {
    position: relative;
    display: flex;
    align-items: center;
    min-block-size: var(--_height);
    border-radius: var(--md-comp-outlined-text-field-container-shape);
  }
  .tf-multiline .tf-field {
    align-items: flex-start;
  }

  .tf-input {
    flex: 1;
    min-inline-size: 0;
    box-sizing: border-box;
    margin: 0;
    padding-block: var(--_block-padding);
    padding-inline: var(--_padding);
    border: 0;
    background: transparent;
    color: var(--_input);
    caret-color: var(--_caret);
    font: var(--md-sys-typescale-body-large);
    letter-spacing: var(--md-sys-typescale-body-large-tracking);
  }
  /* The outline is the focus indicator (md.comp.outlined-text-field.focus.outline). */
  .tf-input:focus-visible {
    outline: none;
  }
  .tf-input::placeholder {
    color: var(--md-sys-color-on-surface-variant);
    opacity: 1;
  }
  textarea.tf-input {
    resize: vertical;
  }
  .tf-mono .tf-input {
    font-family: var(--app-font-mono);
  }
  .tf-leading .tf-input {
    padding-inline-start: var(--md-spec-text-field-padding-between-icon-and-text);
  }
  .tf-trailing .tf-input {
    padding-inline-end: var(--md-spec-text-field-padding-between-icon-and-text);
  }

  .tf-icon {
    display: inline-flex;
    flex-shrink: 0;
    color: var(--_icon);
  }
  .tf-multiline .tf-icon {
    margin-block-start: calc(
      (var(--_height) - var(--md-comp-outlined-text-field-leading-icon-size)) / 2
    );
  }
  .tf-icon-leading {
    margin-inline-start: var(--md-spec-text-field-padding-with-icons);
  }
  .tf-icon-trailing {
    margin-inline-end: var(--md-spec-text-field-padding-with-icons);
    color: var(--_trailing-icon);
  }

  /* Label: on the input line at rest, in the notch once floating. */
  .tf-label {
    position: absolute;
    inset-block-start: calc(var(--_height) / 2);
    inset-inline-start: var(--_label-start);
    max-inline-size: calc(100% - var(--_label-start) - var(--_padding));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    translate: 0 -50%;
    color: var(--_label);
    font: var(--md-sys-typescale-body-large);
    letter-spacing: var(--md-sys-typescale-body-large-tracking);
    pointer-events: none;
    transition:
      inset-block-start var(--app-motion-spring-fast-spatial),
      inset-inline-start var(--app-motion-spring-fast-spatial),
      font-size var(--app-motion-spring-fast-effects),
      line-height var(--app-motion-spring-fast-effects),
      color var(--app-motion-spring-fast-effects);
  }
  .tf-floating .tf-label {
    inset-block-start: 0;
    inset-inline-start: var(--md-spec-text-field-padding);
    max-inline-size: calc(100% - 2 * var(--md-spec-text-field-padding));
    font: var(--md-sys-typescale-body-small);
    letter-spacing: var(--md-sys-typescale-body-small-tracking);
  }

  /* Outline: a fieldset whose border the legend interrupts. The border of a
     fieldset is centred on the middle of its legend, so the fieldset starts
     half a legend line above the container, less half the border. */
  .tf-outline {
    position: absolute;
    inset: 0;
    inset-block-start: calc(
      var(--_outline-width) / 2 - var(--md-sys-typescale-body-small-line-height) / 2
    );
    margin: 0;
    min-inline-size: 0;
    padding-block: 0;
    padding-inline: calc(
      var(--md-spec-text-field-padding) - var(--md-spec-text-field-populated-label-padding) -
        var(--_outline-width)
    );
    border: var(--_outline-width) solid var(--_outline);
    border-radius: var(--md-comp-outlined-text-field-container-shape);
    pointer-events: none;
    transition: border-color var(--app-motion-spring-fast-effects);
  }
  .tf-notch {
    float: unset;
    display: block;
    inline-size: auto;
    max-inline-size: 0;
    block-size: var(--md-sys-typescale-body-small-line-height);
    padding: 0;
    overflow: hidden;
    white-space: nowrap;
    font: var(--md-sys-typescale-body-small);
    letter-spacing: var(--md-sys-typescale-body-small-tracking);
    transition: max-inline-size var(--app-motion-spring-fast-effects);
  }
  .tf-notch span {
    display: inline-block;
    padding-inline: var(--md-spec-text-field-populated-label-padding);
    visibility: hidden;
  }
  .tf-floating .tf-notch {
    max-inline-size: 100%;
  }

  .tf-supporting {
    margin: 0;
    padding-block-start: var(--md-spec-text-field-supporting-text-top-padding);
    padding-inline: var(--md-spec-text-field-padding);
    color: var(--_supporting);
    font: var(--md-sys-typescale-body-small);
    letter-spacing: var(--md-sys-typescale-body-small-tracking);
  }

  /* States, in rising priority: hover, focus, error, disabled. */
  @media (hover: hover) {
    .tf-field:hover {
      --_outline: var(--md-sys-color-on-surface);
      --_label: var(--md-sys-color-on-surface);
    }
    .tf-error .tf-field:hover {
      --_outline: var(--md-sys-color-on-error-container);
      --_label: var(--md-sys-color-on-error-container);
      --_trailing-icon: var(--md-sys-color-on-error-container);
    }
  }
  .tf-error {
    --_outline: var(--md-sys-color-error);
    --_label: var(--md-sys-color-error);
    --_supporting: var(--md-sys-color-error);
    --_trailing-icon: var(--md-sys-color-error);
    --_caret: var(--md-sys-color-error);
  }
  .tf-focused .tf-field,
  .tf-focused .tf-field:hover {
    --_outline: var(--md-sys-color-primary);
    --_outline-width: var(--md-comp-outlined-text-field-focus-outline-width);
    --_label: var(--md-sys-color-primary);
  }
  .tf-error.tf-focused .tf-field,
  .tf-error.tf-focused .tf-field:hover {
    --_outline: var(--md-sys-color-error);
    --_label: var(--md-sys-color-error);
    --_trailing-icon: var(--md-sys-color-error);
  }
  .tf-disabled,
  .tf-disabled .tf-field:hover {
    --_outline: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-outlined-text-field-disabled-outline-opacity) * 100%),
      transparent
    );
    --_disabled-content: color-mix(
      in srgb,
      var(--md-sys-color-on-surface)
        calc(var(--md-comp-outlined-text-field-disabled-input-text-opacity) * 100%),
      transparent
    );
    --_label: var(--_disabled-content);
    --_input: var(--_disabled-content);
    --_supporting: var(--_disabled-content);
    --_icon: var(--_disabled-content);
    --_trailing-icon: var(--_disabled-content);
  }
  .tf-disabled .tf-input {
    cursor: not-allowed;
  }
</style>
