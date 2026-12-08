<!--
  The attachments queued in the draft: media as thumbnails, everything else as
  cards, each with a remove button. A placeholder stands in for clipboard
  images that are still being saved.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import FileCard from "../message/FileCard.svelte";
  import MediaThumb from "../message/MediaThumb.svelte";
  import { attachmentType } from "$lib/chat/attachments";
  import type { SelectedFile } from "$lib/state/model";
  import { fileExtensionLabel, fileNameFromPath, fileSizeStr } from "$lib/utils/file-utils";

  interface Props {
    files: readonly SelectedFile[];
    /** A pasted image is still on its way into the tray. */
    pending?: boolean;
    onopen: (path: string) => void;
    onremove: (path: string) => void;
  }

  let { files, pending = false, onopen, onremove }: Props = $props();

  const media = $derived(
    files.filter((f) => {
      const type = attachmentType(f.info?.name ?? f.path);
      return f.info?.type !== "folder" && (type === "image" || type === "video");
    }),
  );
  const others = $derived(files.filter((f) => !media.includes(f)));
</script>

<div class="tray" aria-label="Attachments">
  {#each media as file (file.path)}
    {@const name = file.info?.name ?? fileNameFromPath(file.path, "file")}
    <div class="tray-media">
      <MediaThumb
        attachment={{ name, path: file.path, type: attachmentType(name) }}
        onopen={() => onopen(file.path)}
      />
      <button class="tray-remove" onclick={() => onremove(file.path)} aria-label="Remove {name}">
        <Icon name="close" size={14} />
      </button>
    </div>
  {/each}
  {#each others as file (file.path)}
    {@const name = file.info?.name ?? fileNameFromPath(file.path, "file")}
    <FileCard
      compact
      icon={file.info?.type === "folder" ? "folder" : "draft"}
      {name}
      size={file.info?.size_bytes ? fileSizeStr(file.info.size_bytes) : undefined}
      badge={file.info?.type === "folder" ? "FOLDER" : fileExtensionLabel(name)}
      onclick={() => onopen(file.path)}
    >
      {#snippet action()}
        <button
          class="tray-remove tray-remove-card"
          onclick={(event) => {
            event.stopPropagation();
            onremove(file.path);
          }}
          aria-label="Remove {name}"
        >
          <Icon name="close" size={14} />
        </button>
      {/snippet}
    </FileCard>
  {/each}
  {#if pending}
    <div class="tray-media tray-pending"><Icon name="hourglass_top" size={20} /></div>
  {/if}
</div>

<style>
  .tray {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    padding: 4px 2px 6px;
    scrollbar-width: thin;
  }
  .tray-media {
    position: relative;
    flex-shrink: 0;
    width: 76px;
    height: 76px;
    border-radius: 16px;
    overflow: hidden;
    animation: rise var(--md-spring-fast-spatial-dur) var(--md-spring-fast-spatial);
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
  .tray-pending {
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-on-surface-variant);
  }
  .tray-remove {
    position: absolute;
    top: 4px;
    right: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border: none;
    border-radius: 11px;
    background: color-mix(in srgb, var(--md-sys-color-scrim) 65%, transparent);
    color: white;
    cursor: pointer;
    z-index: 1;
  }
  .tray-remove-card {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface-variant);
  }
</style>
