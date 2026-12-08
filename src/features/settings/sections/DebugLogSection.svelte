<!--
  The session's log of backend events and transfers, newest at the bottom.
-->
<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { copyToClipboard } from "$lib/platform/clipboard";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { errorText } from "$lib/utils/errors";

  const { logs } = getAppState();
  let open = $state(false);
  let logEl: HTMLDivElement | undefined = $state();

  // Keep the newest entry in view while the log is open.
  $effect(() => {
    if (open && logs.entries.length && logEl) {
      const frame = requestAnimationFrame(() => {
        if (logEl) logEl.scrollTop = logEl.scrollHeight;
      });
      return () => cancelAnimationFrame(frame);
    }
  });

  async function copyLog() {
    const text = logs.entries
      .map((l) => `[${l.time}] ${l.level.toUpperCase()} ${l.text}`)
      .join("\n");
    try {
      await copyToClipboard(text);
      notify("Log copied to clipboard");
    } catch (error) {
      notify(`Couldn't copy the log: ${errorText(error)}`);
    }
  }
</script>

<SettingsSection icon="bug_report" title="Debug Log" collapsible bind:open bodyClass="gap-2 mt-3">
  {#snippet badge()}
    {#if logs.entries.length > 0}
      <span
        class="text-[10px] px-1.5 py-0.5 rounded-full bg-surface-container-high text-on-surface-variant"
      >
        {logs.entries.length}
      </span>
    {/if}
  {/snippet}

  <p class="text-xs text-on-surface-variant">Real-time log of backend events and transfers.</p>
  <div bind:this={logEl} class="debug-log">
    {#if logs.entries.length === 0}
      <div class="text-xs text-on-surface-variant opacity-40 text-center py-4">
        No log entries yet
      </div>
    {:else}
      {#each logs.entries as log (log)}
        <div
          class="debug-entry"
          class:debug-error={log.level === "error"}
          class:debug-warn={log.level === "warn"}
          class:debug-success={log.level === "success"}
        >
          <span class="debug-time">{log.time}</span>
          <span class="debug-level">{log.level.toUpperCase()}</span>
          <span class="debug-text">{log.text}</span>
        </div>
      {/each}
    {/if}
  </div>
  <div class="flex gap-2">
    <Button variant="elevated" onclick={() => logs.clear()}>
      <Icon name="delete_sweep" size={16} />
      Clear log
    </Button>
    <Button variant="elevated" onclick={copyLog}>
      <Icon name="content_copy" size={16} />
      Copy log
    </Button>
  </div>
</SettingsSection>

<style>
  .debug-log {
    max-height: 300px;
    overflow-y: auto;
    border-radius: 8px;
    background: var(--md-sys-color-surface-container-lowest);
    border: 1px solid var(--md-sys-color-outline-variant);
    padding: 4px 0;
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--md-sys-color-outline) 30%, transparent) transparent;
  }
  .debug-entry {
    display: flex;
    gap: 6px;
    padding: 2px 8px;
    font-family: var(--font-mono);
    font-size: 10px;
    line-height: 1.5;
    align-items: baseline;
  }
  .debug-entry:hover {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 4%, transparent);
  }
  .debug-time {
    color: var(--md-sys-color-on-surface-variant);
    opacity: 0.5;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .debug-level {
    flex-shrink: 0;
    width: 48px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant);
  }
  .debug-error .debug-level {
    color: var(--md-sys-color-error);
  }
  .debug-warn .debug-level {
    color: var(--md-sys-color-tertiary);
  }
  .debug-success .debug-level {
    color: #4caf50;
  }
  .debug-text {
    color: var(--md-sys-color-on-surface);
    white-space: pre-wrap;
    word-break: break-all;
    min-width: 0;
  }
  .debug-error .debug-text {
    color: var(--md-sys-color-error);
  }
</style>
