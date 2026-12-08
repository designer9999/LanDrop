<!-- The files and folders of a message, one row each. -->
<script lang="ts">
  import FileCard from "./FileCard.svelte";
  import { fileIcon, fileSummary } from "./file-icon";
  import type { MessageAttachment } from "$lib/state/model";

  interface Props {
    files: MessageAttachment[];
    onopen: (file: MessageAttachment) => void;
  }

  let { files, onopen }: Props = $props();
</script>

<div class="files">
  {#each files as file, index (file.path + index)}
    {@const folder = file.type === "folder"}
    <FileCard
      icon={fileIcon(file.name, folder)}
      name={file.name}
      summary={fileSummary(
        file.name,
        file.size,
        folder ? { fileCount: file.fileCount } : undefined,
      )}
      verb={folder ? "Open folder" : "Preview"}
      onclick={() => onopen(file)}
    />
  {/each}
</div>

<style>
  .files {
    display: flex;
    flex-direction: column;
    gap: var(--md-sys-measurement-space50);
    min-inline-size: min(var(--app-file-row-min-width), 100%);
  }
</style>
