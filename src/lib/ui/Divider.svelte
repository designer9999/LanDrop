<!--
  Material 3 divider (Components/Divider.txt): 1dp, outline-variant.
  Full width by default; `inset` indents it 16dp at the start or at both
  ends. Dividers are decorative, so they carry no separator role unless the
  surrounding widget needs one (pass `role="separator"`).
-->
<script lang="ts">
  interface Props {
    inset?: "none" | "start" | "middle";
    vertical?: boolean;
    role?: "separator" | "presentation";
  }

  let { inset = "none", vertical = false, role = "presentation" }: Props = $props();
</script>

<div
  class="divider divider-inset-{inset}"
  class:divider-vertical={vertical}
  {role}
  aria-orientation={role === "separator" && vertical ? "vertical" : undefined}
></div>

<style>
  .divider {
    flex-shrink: 0;
    block-size: var(--md-comp-divider-thickness);
    background-color: var(--md-sys-color-outline-variant);
  }
  .divider-inset-start {
    margin-inline-start: var(--md-spec-divider-inset);
  }
  .divider-inset-middle {
    margin-inline: var(--md-spec-divider-inset);
  }
  .divider-vertical {
    align-self: stretch;
    inline-size: var(--md-comp-divider-thickness);
    block-size: auto;
  }
  .divider-vertical.divider-inset-start {
    margin-inline: 0;
    margin-block-start: var(--md-spec-divider-inset);
  }
  .divider-vertical.divider-inset-middle {
    margin-inline: 0;
    margin-block: var(--md-spec-divider-inset);
  }
</style>
