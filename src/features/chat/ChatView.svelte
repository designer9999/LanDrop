<!--
  Timeline, composer, selection mode and conversation dialogs. The shell routes
  desktop file drops here while this conversation is on screen.
-->
<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { appValues } from "$lib/design/tokens";
  import Button from "$lib/ui/Button.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import ForwardDialog from "./ForwardDialog.svelte";
  import SelectionBar from "./SelectionBar.svelte";
  import TrustNotice from "../common/TrustNotice.svelte";
  import Dialog from "$lib/ui/Dialog.svelte";
  import EmptyState from "../common/EmptyState.svelte";
  import TitleBar from "../../app/TitleBar.svelte";
  import ChatHeader from "./ChatHeader.svelte";
  import MessageList from "./MessageList.svelte";
  import Composer from "./composer/Composer.svelte";
  import MediaViewer from "./viewer/MediaViewer.svelte";
  import FilePreviewDialog from "./viewer/FilePreviewDialog.svelte";
  import { setChatContext } from "./chat-context";
  import { getAppState } from "$lib/state/app-state.svelte";
  import type { DiscoveredDevice, MessageAttachment } from "$lib/state/model";
  import { notify } from "$lib/state/snackbar.svelte";
  import type { ChatController } from "$lib/chat/chat-controller";
  import {
    describePickedFile,
    getFileInfo,
    openFile,
    pickFiles,
    pickFolder,
    readFilePreview,
  } from "$lib/platform/files";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { pickCameraMedia } from "$lib/platform/android";
  import type { FilePreview } from "$lib/platform/types";
  import { attachmentType, attachmentsFromSelection } from "$lib/chat/attachments";
  import { errorText } from "$lib/utils/errors";
  import { fileNameFromPath } from "$lib/utils/file-utils";

  interface Props {
    device: DiscoveredDevice;
    controller: ChatController;
    onback?: () => void;
    ondevicesettings: (id: string) => void;
  }

  let { device, controller, ondevicesettings, onback }: Props = $props();

  const app = getAppState();

  let header: ChatHeader | undefined = $state();
  let list: MessageList | undefined = $state();
  let composer: Composer | undefined = $state();
  let highlightId = $state<string | null>(null);
  let viewer = $state<{ items: MessageAttachment[]; index: number } | null>(null);
  let viewerOpen = $state(false);
  let preview = $state<{ path: string; data: FilePreview | null; loading: boolean } | null>(null);
  let previewOpen = $state(false);
  let highlightTimer: ReturnType<typeof setTimeout> | undefined;
  const selection = new SvelteSet<string>();

  let removal = $state.raw<"clear" | "conversation" | "everyone" | "local">("local");
  let removing = $state.raw<ReadonlySet<string>>(new Set());
  let forwarding = $state<string>();
  let confirming = $state(false);

  const query = $derived(app.messageSearch.trim());
  const filtered = $derived(!!query || app.starredOnly);
  const messages = $derived.by(() => {
    if (query) return app.messages.search(query, device.id, app.starredOnly);
    if (app.starredOnly) return app.messages.starred(device.id);
    return app.messages.forPeer(device.id);
  });

  const selected = $derived(
    selection.size ? messages.filter((message) => selection.has(message.id)) : [],
  );

  export function search() {
    if (!selection.size) header?.search();
  }

  export function back() {
    if (selection.size) endSelection();
    else if (header?.closeSearch()) return true;
    else if (app.starredOnly) app.starredOnly = false;
    else if (controller.voice.recorder.engaged) void controller.voice.keep(true);
    else if (app.draft.editing) app.draft.stopEditing();
    else if (app.draft.replyingTo) app.draft.setReplyTo(null);
    else return false;
    return true;
  }

  function resetFilters() {
    header?.closeSearch();
    app.messageSearch = "";
    app.starredOnly = false;
  }

  function endSelection() {
    selection.clear();
    if (!IS_MOBILE) void tick().then(() => composer?.focus());
  }

  async function select(id: string) {
    if (controller.voice.recorder.engaged) {
      await controller.voice.keep(true);
      if (controller.voice.recorder.engaged) return;
    }
    if (!selection.delete(id)) selection.add(id);
    await tick();
    list?.focusRow(id);
  }

  function confirm(kind: typeof removal, ids: ReadonlySet<string> = selection) {
    removal = kind;
    removing = new Set(ids);
    confirming = true;
  }

  function remove() {
    confirming = false;
    if (removal === "clear") {
      app.messages.clear(device.id);
      notify("Chat cleared. Starred messages kept.");
    } else if (removal === "conversation") {
      app.forgetConversation(device.id);
      notify("Conversation deleted");
    } else if (removal === "everyone") {
      void controller.deleteForEveryone([...removing][0]);
    } else {
      controller.deleteForMe(removing);
      notify(removing.size === 1 ? "Message deleted" : "Messages deleted");
    }
    endSelection();
  }

  setChatContext({
    get controller() {
      return controller;
    },
    get selection() {
      return selection;
    },
    select,
    forward: (id) => (forwarding = id),
    remove: (id, everyone) => confirm(everyone ? "everyone" : "local", new Set([id])),
    openMedia,
    openFilePreview,
    revealMessage,
    focusComposer: () => composer?.focus(),
  });

  function mediaOf(attachments: readonly MessageAttachment[] | undefined): MessageAttachment[] {
    return (attachments ?? []).flatMap((a) =>
      a.type === "folder"
        ? (a.children ?? []).filter((c) => c.type === "image" || c.type === "video")
        : a.type === "image" || a.type === "video"
          ? [a]
          : [],
    );
  }

  function showViewer(items: MessageAttachment[], index: number) {
    viewer = { items, index };
    viewerOpen = true;
  }

  function openMedia(_messageId: string, path: string) {
    const items = app.messages
      .forPeer(device.id)
      .flatMap((m) => (m.deleted ? [] : mediaOf(m.attachments)));
    const index = items.findIndex((item) => item.path === path);
    if (index >= 0) showViewer(items, index);
    else {
      showViewer([{ name: fileNameFromPath(path, "media"), path, type: attachmentType(path) }], 0);
    }
  }

  async function openFilePreview(path: string) {
    // A picker URI can end in a provider ID. Use its display name and let
    // the viewer step through this draft in the order the user picked it.
    const draft = app.draft.files.find((file) => file.path === path);
    const name = draft?.info?.name ?? fileNameFromPath(path, "media");
    const kind = attachmentType(name);
    if (draft?.info?.type !== "folder" && (kind === "image" || kind === "video")) {
      const media = draft ? mediaOf(attachmentsFromSelection(app.draft.files)) : [];
      const index = media.findIndex((item) => item.path === path);
      if (index >= 0) showViewer(media, index);
      else showViewer([{ name, path, type: kind }], 0);
      return;
    }
    const info = await getFileInfo(path).catch(() => null);
    if (info?.type === "folder") {
      await openFile(path).catch((error) =>
        notify(`Couldn't open the folder: ${errorText(error)}`),
      );
      return;
    }
    preview = { path, data: null, loading: true };
    previewOpen = true;
    try {
      const data = await readFilePreview(path, 400);
      if (preview?.path === path) preview = { path, data, loading: false };
    } catch {
      if (preview?.path === path) preview = { path, data: null, loading: false };
    }
  }

  function revealMessage(id: string) {
    if (filtered) resetFilters();
    // Wait for the full list to render before looking for the row.
    void tick().then(() => {
      if (list?.reveal(id)) {
        highlightId = id;
        clearTimeout(highlightTimer);
        highlightTimer = setTimeout(() => (highlightId = null), appValues["highlight-duration"].ms);
      } else {
        notify("The original message is no longer in this conversation");
      }
    });
  }

  onDestroy(() => clearTimeout(highlightTimer));

  export function allowDrop() {
    return !app.draft.editing && !controller.voice.recorder.engaged && !selection.size;
  }

  export async function addPaths(paths: string[]) {
    // This view belongs to one device; queue there even if the user switches away.
    const target = device.id;
    for (const path of paths) {
      app.drafts.addFile(target, path, await describePickedFile(path));
    }
    composer?.focus();
  }

  let picking = $state(false);

  export async function attachFiles(source: "files" | "folder" | "camera" = "files") {
    if (picking || selection.size) return;
    if (app.draft.editing || controller.voice.recorder.engaged) {
      notify("Finish the edit or recording before attaching files");
      return;
    }
    picking = true;
    const target = device.id;
    try {
      await app.drafts.prepareAttachments(async () => {
        if (source === "camera") {
          app.drafts.addFiles(target, await pickCameraMedia());
        } else {
          const paths = await (source === "folder" ? pickFolder() : pickFiles());
          if (paths?.length) await addPaths(paths);
        }
      });
    } catch (error) {
      notify("Couldn't attach files. " + errorText(error));
    } finally {
      picking = false;
    }
  }
</script>

<section
  class="relative flex flex-1 flex-col min-w-0 min-h-0"
  aria-label="Conversation with {device.alias}"
>
  <h1 class="sr-only">{device.alias}</h1>
  {#snippet conversationBar()}
    {#if selection.size}
      <SelectionBar {selected} onclose={endSelection} ondelete={() => confirm("local")} />
    {:else}
      <ChatHeader
        bind:this={header}
        {device}
        resultCount={messages.length}
        {onback}
        onsettings={() => ondevicesettings(device.id)}
        onclear={() => confirm("clear")}
        ondelete={() => confirm("conversation")}
      />
    {/if}
  {/snippet}
  {#if onback && !IS_MOBILE}
    <TitleBar>{@render conversationBar()}</TitleBar>
  {:else}
    {@render conversationBar()}
  {/if}

  {#if messages.length > 0}
    <MessageList
      bind:this={list}
      {messages}
      peerAlias={device.alias}
      {filtered}
      {highlightId}
      {query}
    />
  {:else if filtered}
    <EmptyState
      icon={query ? "search_off" : "star"}
      title={query ? "No matches" : "No starred messages"}
    >
      <p>
        {query
          ? "Try another word or file name."
          : "Star a message from its menu to keep it here, even when you clear the chat."}
      </p>
      {#snippet actions()}<Button variant="tonal" onclick={resetFilters}>
          Show all messages
        </Button>{/snippet}
    </EmptyState>
  {:else}
    <EmptyState
      icon="devices"
      title={device.online ? "Share with " + device.alias : device.alias + " is offline"}
    >
      <p>
        {device.online
          ? IS_MOBILE
            ? "Take a photo, attach a file, record a voice note or write a message."
            : "Drop files here, paste a screenshot or write a message."
          : "Open LanDrop on both devices to send."}
      </p>
      {#snippet actions()}
        {#if device.online}
          <Button variant="tonal" disabled={picking} onclick={() => attachFiles()}>
            <Icon name="attach_file" />Choose files
          </Button>
        {/if}
        <div class="mt-3 max-w-(--app-notice-text-max-width)"><TrustNotice /></div>
      {/snippet}
    </EmptyState>
  {/if}
  <div hidden={selection.size > 0}>
    <Composer
      bind:this={composer}
      peerAlias={device.alias}
      {picking}
      onpick={attachFiles}
      onaddpaths={addPaths}
    />
  </div>
</section>

{#if forwarding}
  <ForwardDialog id={forwarding} onclose={() => (forwarding = undefined)} />
{/if}

{#if viewer}
  <MediaViewer
    bind:open={viewerOpen}
    items={viewer.items}
    bind:index={viewer.index}
    onclose={() => (viewer = null)}
  />
{/if}

{#if preview}
  <FilePreviewDialog
    bind:open={previewOpen}
    preview={preview.data}
    path={preview.path}
    loading={preview.loading}
    onclose={() => (preview = null)}
  />
{/if}

<Dialog
  bind:open={confirming}
  role="alertdialog"
  headline={removal === "clear"
    ? "Clear this chat?"
    : removal === "conversation"
      ? "Delete this conversation?"
      : removal === "everyone"
        ? "Delete for everyone?"
        : removing.size > 1
          ? "Delete " + removing.size + " messages?"
          : "Delete this message?"}
  confirmLabel={removal === "clear" ? "Clear chat" : "Delete"}
  confirmDisabled={removal === "everyone" && !device.online}
  onconfirm={remove}
>
  <p>
    {#if removal === "clear"}
      This removes messages with {device.alias} from this device only. Starred messages stay.
    {:else if removal === "conversation"}
      This removes all messages with {device.alias} from this device, including starred messages.
      {#if !device.online && !app.drafts.isEmpty(device.id)}Your unsent draft will also be lost.{/if}
    {:else if removal === "everyone"}
      This removes your message here and asks {device.alias} to remove it too. Older versions may keep
      a copy.
      {#if !device.online}Wait for the device to reconnect.{/if}
    {:else}
      This removes {removing.size === 1 ? "the message" : "these messages"} from this device only.
    {/if}
    Files saved outside LanDrop stay in place.
  </p>
</Dialog>
