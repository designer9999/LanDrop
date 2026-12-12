<script lang="ts">
  import { SvelteSet } from "svelte/reactivity";
  import { IS_MOBILE } from "$lib/platform/platform";
  import type { MessageAttachment } from "$lib/state/model";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import FileCard from "./FileCard.svelte";
  import { fileIcon, fileSummary } from "./file-icon";

  interface Props {
    files: MessageAttachment[];
    query: string;
    onopen: (file: MessageAttachment) => void;
  }
  let { files, query, onopen }: Props = $props();
  const expanded = new SvelteSet<string>();

  function toggle(path: string) {
    if (!expanded.delete(path)) expanded.add(path);
  }
</script>

{#snippet card(file: MessageAttachment)}
  <FileCard
    icon={fileIcon(file.name, false)}
    name={file.name}
    summary={fileSummary(file.name, file.size)}
    verb="Preview"
    onclick={() => onopen(file)}
  />
{/snippet}

<div class="files flex flex-col gap-1">
  {#each files as file, index (file.path + index)}
    {#if file.type === "folder"}
      {@const children = file.children ?? []}
      {@const open = expanded.has(file.path)}
      {@const visible = open
        ? children
        : query
          ? children.filter((child) => child.name.toLowerCase().includes(query.toLowerCase()))
          : []}
      {@const fold = IS_MOBILE || children.length > 0}
      <FileCard
        icon="folder"
        name={file.name}
        summary={fileSummary(file.name, file.size, { fileCount: file.fileCount })}
        verb={fold ? (open ? "Collapse folder" : "Show files in") : "Open folder"}
        expanded={fold ? open : undefined}
        onclick={() => (fold ? toggle(file.path) : onopen(file))}
      >
        {#snippet action()}
          {#if !IS_MOBILE && fold}
            <IconButton inherit title="Open folder" onclick={() => onopen(file)}>
              <Icon name="folder_open" />
            </IconButton>
          {/if}
        {/snippet}
      </FileCard>
      {#each visible as child, childIndex (child.path + childIndex)}
        {@render card(child)}
      {/each}
      {#if open && (!children.length || children.length < (file.fileCount ?? 0))}
        <p class="type-body-small px-2">Only {children.length} files are listed in this message.</p>
      {/if}
    {:else}
      {@render card(file)}
    {/if}
  {/each}
</div>

<style>
  .files {
    min-inline-size: min(var(--app-file-row-min-width), 100%);
  }
</style>
