<!--
  The line under a message that did not make it: ours offers Retry, a received
  batch says what is missing.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";

  interface Props {
    /** One of our own messages (it can be sent again). */
    mine: boolean;
    error?: string;
    onretry: () => void;
  }

  let { mine, error, onretry }: Props = $props();
</script>

{#if mine}
  <div class="failed-line">
    <Icon name="error" size={14} />
    <span>{error === "Cancelled" ? "Cancelled" : "Not delivered"}</span>
    <button onclick={onretry}>Retry</button>
  </div>
{:else}
  <div class="failed-line failed-line-received">
    <Icon name="warning" size={14} /><span>{error ?? "Some files did not arrive"}</span>
  </div>
{/if}

<style>
  .failed-line {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: 3px;
    font-size: 12px;
    color: var(--md-sys-color-error);
  }
  .failed-line button {
    border: none;
    background: transparent;
    color: var(--md-sys-color-primary);
    font: inherit;
    font-weight: 600;
    padding: 2px 6px;
    border-radius: 8px;
    cursor: pointer;
  }
  .failed-line button:hover {
    background: color-mix(in srgb, var(--md-sys-color-primary) 10%, transparent);
  }
  .failed-line-received {
    color: var(--md-sys-color-on-surface-variant);
  }
</style>
