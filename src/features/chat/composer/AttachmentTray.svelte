<!--
  The attachments queued in the draft, as a row inside the composer: voice
  notes with a small player, pictures and videos as tiles, everything else as
  file cards, each with a remove button. A placeholder stands in for
  clipboard images that are still being saved.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import LoadingIndicator from "$lib/ui/LoadingIndicator.svelte";
  import AudioMessage from "../message/AudioMessage.svelte";
  import FileCard from "../message/FileCard.svelte";
  import MediaThumb from "../message/MediaThumb.svelte";
  import { fileIcon, fileSummary } from "../message/file-icon";
  import { getVoicePlayer } from "$lib/audio/player.svelte";
  import { attachmentType } from "$lib/chat/attachments";
  import type { SelectedFile } from "$lib/state/model";
  import { fileNameFromPath, fileSizeStr } from "$lib/utils/file-utils";

  interface Props {
    files: readonly SelectedFile[];
    /** A pasted image is still on its way into the tray. */
    pending?: boolean;
    onopen: (path: string) => void;
    onremove: (path: string) => void;
  }

  let { files, pending = false, onopen, onremove }: Props = $props();

  const nameOf = (file: SelectedFile) => file.info?.name ?? fileNameFromPath(file.path, "file");
  const voiceNotes = $derived(files.filter((f) => f.voice));
  const media = $derived(
    files.filter((f) => {
      const type = attachmentType(f.info?.name ?? f.path);
      return f.info?.type !== "folder" && (type === "image" || type === "video");
    }),
  );
  const others = $derived(files.filter((f) => !media.includes(f) && !f.voice));
</script>

<ul class="flex gap-2 px-3 pb-1 overflow-x-auto" aria-label="Attachments to send">
  {#each voiceNotes as file (file.path)}
    <li
      class="attachment flex items-center gap-1 ps-2 pe-1 w-(--app-voice-player-width) inset-tint enter-rise"
    >
      <AudioMessage
        compact
        attachment={{ name: nameOf(file), path: file.path, type: "audio", voice: file.voice }}
        key="draft|{file.path}"
      />
      <IconButton
        size="xsmall"
        title="Remove"
        aria-label="Remove voice message"
        onclick={() => {
          getVoicePlayer().forget(`draft|${file.path}`);
          onremove(file.path);
        }}
      >
        <Icon name="close" size={20} />
      </IconButton>
    </li>
  {/each}
  {#each media as file (file.path)}
    {@const name = nameOf(file)}
    <li class="attachment w-(--app-attachment-tile-size) enter-rise">
      <MediaThumb
        attachment={{ name, path: file.path, type: attachmentType(name) }}
        onopen={() => onopen(file.path)}
      />
      <span class="absolute top-1 end-1 inline-flex">
        <IconButton
          size="xsmall"
          variant="tonal"
          title="Remove"
          aria-label="Remove {name}"
          onclick={() => onremove(file.path)}
        >
          <Icon name="close" size={20} />
        </IconButton>
      </span>
    </li>
  {/each}
  {#each others as file (file.path)}
    {@const name = nameOf(file)}
    {@const folder = file.info?.type === "folder"}
    <li class="attachment w-(--app-attachment-card-width) enter-rise">
      <FileCard
        icon={fileIcon(name, folder)}
        {name}
        summary={fileSummary(
          name,
          file.info?.size_bytes ? fileSizeStr(file.info.size_bytes) : undefined,
          folder ? { fileCount: file.info?.count ?? undefined } : undefined,
        )}
        verb={folder ? "Open folder" : "Preview"}
        onclick={() => onopen(file.path)}
      >
        {#snippet action()}
          <IconButton
            size="xsmall"
            title="Remove"
            aria-label="Remove {name}"
            onclick={() => onremove(file.path)}
          >
            <Icon name="close" size={20} />
          </IconButton>
        {/snippet}
      </FileCard>
    </li>
  {/each}
  {#if pending}
    <li
      class="attachment w-(--app-attachment-tile-size) grid place-items-center bg-surface-container-highest"
    >
      <LoadingIndicator size={32} aria-label="Adding the pasted image" />
    </li>
  {/if}
</ul>

<style>
  .attachment {
    position: relative;
    flex-shrink: 0;
    block-size: var(--app-attachment-tile-size);
    border-radius: var(--md-sys-shape-corner-medium);
    overflow: hidden;
  }
</style>
