<!--
  The open conversation: its app bar, the timeline, the composer, files
  dragged onto the window, and the layers that open from it (media viewer,
  file preview, the two confirmations). Offline conversations stay readable.
-->
<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { appValues } from "$lib/design/tokens";
  import Dialog from "$lib/ui/Dialog.svelte";
  import EmptyState from "../common/EmptyState.svelte";
  import ChatHeader from "./ChatHeader.svelte";
  import MessageList from "./MessageList.svelte";
  import Composer from "./composer/Composer.svelte";
  import MediaViewer from "./viewer/MediaViewer.svelte";
  import FilePreviewDialog from "./viewer/FilePreviewDialog.svelte";
  import DropOverlay from "../transfer/DropOverlay.svelte";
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
  import type { FilePreview } from "$lib/platform/types";
  import { onDragDrop } from "$lib/platform/window";
  import { attachmentType } from "$lib/chat/attachments";
  import { errorText } from "$lib/utils/errors";
  import { fileNameFromPath } from "$lib/utils/file-utils";

  interface Props {
    device: DiscoveredDevice;
    controller: ChatController;
    ondevicesettings: (id: string) => void;
  }

  let { device, controller, ondevicesettings }: Props = $props();

  const app = getAppState();

  let list: MessageList | undefined = $state();
  let composer: Composer | undefined = $state();
  let dragOver = $state(false);
  let highlightId = $state<string | null>(null);
  let viewer = $state<{ items: MessageAttachment[]; index: number } | null>(null);
  let viewerOpen = $state(false);
  let preview = $state<{ path: string; data: FilePreview | null; loading: boolean } | null>(null);
  let previewOpen = $state(false);
  let confirmDelete = $state(false);
  let confirmClear = $state(false);
  let highlightTimer: ReturnType<typeof setTimeout> | undefined;

  const filtered = $derived(!!app.messageSearch.trim() || app.starredOnly);
  /** The search the list is showing; the starred filter takes precedence over it. */
  const query = $derived(app.starredOnly ? "" : app.messageSearch.trim());
  const messages = $derived.by(() => {
    if (app.starredOnly) return app.messages.starred(device.id);
    if (query) return app.messages.search(query, device.id);
    return app.messages.forPeer(device.id);
  });

  setChatContext({
    get controller() {
      return controller;
    },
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
    const kind = attachmentType(path);
    if (kind === "image" || kind === "video") {
      showViewer([{ name: fileNameFromPath(path, "media"), path, type: kind }], 0);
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
    if (filtered) {
      app.messageSearch = "";
      app.starredOnly = false;
    }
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

  async function addPaths(paths: string[]) {
    // This view belongs to one device; queue there even if the user switches away.
    const target = device.id;
    for (const path of paths) {
      app.drafts.addFile(target, path, await describePickedFile(path));
    }
    composer?.focus();
  }

  async function handlePickFiles() {
    const result = await pickFiles();
    if (result?.length) await addPaths(result);
  }

  async function handlePickFolder() {
    const result = await pickFolder();
    if (result?.length) await addPaths(result);
  }

  async function openReceiveFolder() {
    const folder = (device.outFolder ?? app.settings.receiveOptions.outFolder)?.trim();
    if (!folder) {
      notify("Choose a receive folder in Settings first");
      return;
    }
    await openFile(folder).catch(() => notify("Couldn't open the receive folder"));
  }

  // App-owned copies of the removed messages' attachments are released by the
  // app state itself, once no remaining message shows them.
  function clearChat() {
    app.messages.clear(device.id);
    confirmClear = false;
    notify(`Cleared chat with ${device.alias}`);
  }

  function deleteConversation() {
    const alias = device.alias;
    app.forgetConversation(device.id);
    confirmDelete = false;
    notify(`Deleted conversation with ${alias}`);
  }

  onMount(() => {
    if (IS_MOBILE) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    onDragDrop(
      (paths) => {
        dragOver = false;
        if (!app.activeDeviceOnline) {
          notify(`${device.alias} is offline`);
          return;
        }
        void addPaths(paths);
      },
      () => (dragOver = true),
      () => (dragOver = false),
    )
      .then((fn) => (disposed ? fn() : (unlisten = fn)))
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  });
</script>

<section class="chat" aria-label="Conversation with {device.alias}">
  <ChatHeader
    {device}
    resultCount={filtered ? messages.length : null}
    onsettings={() => ondevicesettings(device.id)}
    onopenfolder={openReceiveFolder}
    onclear={() => (confirmClear = true)}
    ondelete={() => (confirmDelete = true)}
  />

  {#if messages.length > 0}
    <MessageList
      bind:this={list}
      {messages}
      peerAlias={device.alias}
      {filtered}
      {highlightId}
      {query}
    />
  {:else if app.starredOnly}
    <EmptyState icon="star" title="No starred messages">
      <p>Star a message from its menu to keep it here, even after the chat is cleared.</p>
    </EmptyState>
  {:else if filtered}
    <EmptyState icon="search_off" title="Nothing found">
      <p>No message or file name in this conversation contains “{app.messageSearch.trim()}”.</p>
    </EmptyState>
  {:else}
    <EmptyState icon="waving_hand" title="Say hi to {device.alias}">
      <p>
        {device.online
          ? "Type a message, paste a screenshot, or drop files anywhere in this window."
          : `${device.alias} is offline. You can write here as soon as it is back.`}
      </p>
    </EmptyState>
  {/if}

  <Composer
    bind:this={composer}
    peerAlias={device.alias}
    onpickfiles={handlePickFiles}
    onpickfolder={handlePickFolder}
    onaddpaths={addPaths}
  />

  {#if dragOver && app.activeDeviceOnline}
    <DropOverlay peerAlias={device.alias} />
  {/if}
</section>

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
  bind:open={confirmClear}
  role="alertdialog"
  icon="mop"
  headline="Clear this chat?"
  confirmLabel="Clear"
  dismissLabel="Keep"
  onconfirm={clearChat}
  onclose={() => (confirmClear = false)}
>
  <p>
    Messages with {device.alias} are removed from this device. Starred messages stay, and received files
    stay in your receive folder.
  </p>
</Dialog>

<Dialog
  bind:open={confirmDelete}
  role="alertdialog"
  icon="delete_forever"
  headline="Delete this conversation?"
  confirmLabel="Delete"
  dismissLabel="Keep"
  onconfirm={deleteConversation}
  onclose={() => (confirmDelete = false)}
>
  <p>
    All messages with {device.alias} are removed from this device, including starred ones. Received files
    stay in your receive folder.
  </p>
</Dialog>

<style>
  .chat {
    position: relative;
    flex: 1;
    display: flex;
    flex-direction: column;
    min-inline-size: 0;
    min-block-size: 0;
  }
</style>
