<!--
  The session's log of backend events and transfers, newest at the bottom,
  behind a row that shows and hides it.
-->
<script lang="ts">
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import ListItem from "$lib/ui/ListItem.svelte";
  import SettingsBlock from "../SettingsBlock.svelte";
  import SettingsSection from "../SettingsSection.svelte";
  import { copyToClipboard } from "$lib/platform/clipboard";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { errorText } from "$lib/utils/errors";

  const { logs } = getAppState();
  const uid = $props.id();
  let open = $state(false);
  let logEl: HTMLDivElement | undefined = $state();

  const count = $derived(logs.entries.length);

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

<SettingsSection>
  <ListItem
    supportingText={count === 0
      ? "Nothing logged yet"
      : `${count} ${count === 1 ? "entry" : "entries"} from this session`}
    aria-expanded={open}
    aria-controls="{uid}-log"
    onclick={() => (open = !open)}
  >
    {#snippet leading()}<Icon name="bug_report" />{/snippet}
    Debug log
    {#snippet trailing()}
      <span class="chevron" class:chevron-open={open}><Icon name="expand_more" /></span>
    {/snippet}
  </ListItem>
  {#if open}
    <SettingsBlock>
      <div
        id="{uid}-log"
        bind:this={logEl}
        class="max-h-(--app-log-max-height) overflow-y-auto py-2 rounded-small bg-surface-container-highest"
        role="log"
        aria-label="Debug log"
      >
        {#if count === 0}
          <p class="p-4 text-center text-on-surface-variant type-body-medium">
            Events and transfers of this session show up here.
          </p>
        {:else}
          {#each logs.entries as log (log)}
            <div
              class="entry flex items-baseline gap-2 py-0.5 px-3 type-body-small entry-{log.level}"
            >
              <span class="shrink-0 whitespace-nowrap text-on-surface-variant">{log.time}</span>
              <span class="entry-level">{log.level.toUpperCase()}</span>
              <span class="entry-text min-w-0 text-on-surface whitespace-pre-wrap wrap-anywhere">
                {log.text}
              </span>
            </div>
          {/each}
        {/if}
      </div>
      <div class="flex justify-end gap-2">
        <Button variant="text" onclick={copyLog} disabled={count === 0}>
          <Icon name="content_copy" />
          Copy
        </Button>
        <Button
          variant="text"
          onclick={() => notify("Log cleared", logs.clear())}
          disabled={count === 0}
        >
          <Icon name="delete_sweep" />
          Clear
        </Button>
      </div>
    </SettingsBlock>
  {/if}
</SettingsSection>

<style>
  .chevron {
    display: inline-flex;
    transition: rotate var(--app-motion-spring-fast-spatial);
  }
  .chevron-open {
    rotate: 180deg;
  }

  .entry {
    font-family: var(--app-font-mono);
  }
  .entry-level {
    flex-shrink: 0;
    inline-size: 7ch;
    font-weight: var(--md-ref-typeface-weight-semibold);
    color: var(--md-sys-color-on-surface-variant);
  }
  .entry-error .entry-level,
  .entry-error .entry-text {
    color: var(--md-sys-color-error);
  }
  .entry-warn .entry-level {
    color: var(--md-sys-color-tertiary);
  }
  .entry-success .entry-level {
    color: var(--app-color-success);
  }
  @media (prefers-reduced-motion: reduce) {
    .chevron {
      transition: none;
    }
  }
</style>
