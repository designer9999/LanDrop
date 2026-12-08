<!-- The files and folders of a message, one card each. -->
<script lang="ts">
  import FileCard from "./FileCard.svelte";
  import type { MessageAttachment } from "$lib/state/model";
  import { fileExtensionLabel } from "$lib/utils/file-utils";

  interface Props {
    files: MessageAttachment[];
    onopen: (file: MessageAttachment) => void;
  }

  let { files, onopen }: Props = $props();
</script>

<div class="files">
  {#each files as file, index (file.path + index)}
    <FileCard
      icon={file.type === "folder" ? "folder" : "draft"}
      name={file.name}
      size={file.type === "folder" && file.fileCount
        ? `${file.fileCount} items · ${file.size ?? ""}`
        : file.size}
      badge={file.type === "folder" ? "FOLDER" : fileExtensionLabel(file.name)}
      onclick={() => onopen(file)}
    />
  {/each}
</div>

<style>
  .files {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 4px;
  }
</style>
