<!--
  Composer for the open conversation, as one container: the reply/edit banner
  and the attachment tray on top when there are any, then attach, the
  auto-growing field and the action button. Paste accepts any mix of images
  and copied files; Enter sends, Shift+Enter adds a line, ↑ edits your last
  message, Esc cancels a reply or edit.

  The action button records a voice note while there is nothing to send:
  one click starts, and the bar becomes the recording bar until the note is
  sent or deleted. The recording itself lives in the chat controller, not
  here, because this component is rebuilt for every conversation.

  The field shows its focus by the container's outline, since the field
  itself has none.
-->
<script lang="ts">
  import Dialog from "$lib/ui/Dialog.svelte";
  import Icon from "$lib/ui/Icon.svelte";
  import IconButton from "$lib/ui/IconButton.svelte";
  import { tick } from "svelte";
  import { EMOJI_PACK, insertEmoji } from "$lib/chat/emoji";
  import AttachmentTray from "./AttachmentTray.svelte";
  import ComposerBanner from "./ComposerBanner.svelte";
  import RecordingBar from "./RecordingBar.svelte";
  import { getClipboardFiles, saveClipboardImage } from "$lib/platform/clipboard";
  import { getFileInfo } from "$lib/platform/files";
  import { IS_ANDROID, IS_MOBILE } from "$lib/platform/platform";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { menu } from "$lib/ui/menu-state.svelte";
  import { shortcut } from "$lib/ui/commands";
  import { getChatContext } from "../chat-context";
  import { attachPaste, clipboardMedia } from "./paste";

  interface Props {
    picking: boolean;
    peerAlias: string;
    onpick: (source: "camera" | "files" | "folder") => void;
    onaddpaths: (paths: string[]) => Promise<void>;
  }

  let { picking, peerAlias, onpick, onaddpaths }: Props = $props();

  let discard = $state<{ path: string; capture: boolean }>();
  let confirming = $state(false);

  function removeFile(path: string) {
    const file = draft.files.find((file) => file.path === path);
    const capture = file?.mediaSource === "capture";
    if (!file?.voice && !capture) return draft.removeFile(path);
    discard = { path, capture };
    confirming = true;
  }

  const app = getAppState();
  const draft = app.draft;
  const chat = getChatContext();
  const voice = chat.controller.voice;
  const recorder = voice.recorder;

  let field: HTMLTextAreaElement | undefined = $state();
  /** Clipboard images that are being saved and are not in the tray yet. */
  let pasting = $state(0);

  const online = $derived(app.activeDeviceOnline);
  const editing = $derived(draft.editing);
  const replying = $derived(draft.replyingTo);
  const hasContent = $derived(!!draft.text.trim() || draft.hasFiles);
  // An edit is applied on this device first, so it can be saved while the peer is offline.
  const canSend = $derived(
    editing ? !!draft.text.trim() : online && !picking && pasting === 0 && hasContent,
  );
  const showTray = $derived((draft.hasFiles || pasting > 0) && !editing);
  /** A voice note is being recorded (or waits to be sent) in this conversation. */
  const recordingHere = $derived(recorder.engaged && recorder.peerId === app.activeDeviceId);
  /** The action slot records while there is nothing to send. */
  const showRecord = $derived(
    online &&
      !picking &&
      recorder.available &&
      !editing &&
      !hasContent &&
      pasting === 0 &&
      !recordingHere,
  );

  let recordingBar: RecordingBar | undefined = $state();

  export function focus() {
    field?.focus();
  }

  // Primitive deriveds: the effect below must not re-run on every keystroke.
  const replyId = $derived(draft.value.replyTo);
  const editId = $derived(draft.value.editingId);

  $effect(() => {
    // Focus the field when a reply or edit starts, or the conversation changes.
    void app.activeDeviceId;
    void replyId;
    void editId;
    if (!IS_MOBILE) queueMicrotask(() => field?.focus());
  });

  // `field-sizing: content` grows the field with its text. Engines without it
  // (older WebKit and Android WebViews) get the same result measured here.
  const autoGrow = typeof CSS === "undefined" || !CSS.supports("field-sizing", "content");

  $effect(() => {
    if (!autoGrow || !field) return;
    const element = field;
    const fit = () => {
      element.style.height = "auto";
      element.style.height = `${element.scrollHeight}px`;
    };
    // Re-measure for every change of text (typing, sending, another draft)
    // and whenever the window width changes how the text wraps.
    void draft.text;
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  });

  function send() {
    if (!canSend) return;
    void chat.controller.sendDraft();
  }

  /** `fromKeyboard`: the button was pressed with a key (a click without a pointer). */
  async function startRecording(fromKeyboard: boolean) {
    const peerId = app.activeDeviceId;
    if (!peerId || !online) return;
    const started = voice.start(peerId);
    await tick();
    recordingBar?.focus(fromKeyboard);
    await started;
  }

  async function reviewRecording() {
    await voice.keep(true);
    await tick();
    field?.focus();
  }

  async function sendRecording() {
    await voice.send();
    await tick();
    if (!IS_MOBILE) field?.focus();
  }

  function cancelMode() {
    if (editing) draft.stopEditing();
    else if (replying) draft.setReplyTo(null);
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey && !IS_MOBILE) {
      event.preventDefault();
      send();
    } else if (event.key === "Escape" && (editing || replying)) {
      event.preventDefault();
      cancelMode();
    } else if (event.key === "ArrowUp" && !draft.text && !draft.hasFiles && app.activeDeviceId) {
      const last = app.messages.lastEditable(app.activeDeviceId);
      if (last) {
        event.preventDefault();
        draft.startEditing(last.id);
      }
    }
  }

  async function handlePaste(event: ClipboardEvent) {
    const data = event.clipboardData;
    if (!data || editing) return;

    const byteItems = clipboardMedia(data);
    // The default paste can only be stopped before the first await.
    if (byteItems.length > 0 || (!IS_MOBILE && ![...data.types].includes("text/plain"))) {
      event.preventDefault();
    }

    // The conversation the paste was made in gets it, whatever is open when it is saved.
    const target = app.activeDeviceId;
    pasting += byteItems.length;
    try {
      await app.drafts.prepareAttachments(async () => {
        await attachPaste(byteItems, {
          copiedPaths: async () => (IS_MOBILE ? [] : getClipboardFiles().catch(() => [])),
          attachPaths: onaddpaths,
          attachBytes: async (blob) => {
            const path = await saveClipboardImage(blob, blob.type);
            app.drafts.addFile(target, path, await getFileInfo(path));
          },
          notify,
        });
      });
    } finally {
      pasting -= byteItems.length;
    }
  }

  function openEmoji(anchor: HTMLElement) {
    const input = field;
    if (!input) return;
    const { selectionStart, selectionEnd } = input;
    menu.openAt(anchor, [
      {
        kind: "reactions",
        palette: "insert",
        reactions: EMOJI_PACK,
        onreact: (emoji) => {
          if (!input.isConnected) return;
          const next = insertEmoji(draft.text, emoji, selectionStart, selectionEnd);
          draft.text = next.text;
          void tick().then(() => {
            if (!IS_MOBILE) input.focus();
            input.setSelectionRange(next.caret, next.caret);
          });
        },
      },
    ]);
  }

  function openAttachMenu(anchor: HTMLElement) {
    if (IS_MOBILE) return onpick("files");
    menu.openAt(anchor, [
      {
        kind: "item",
        label: "Files",
        hint: shortcut("files"),
        icon: "attach_file",
        onselect: () => onpick("files"),
      },
      {
        kind: "item",
        label: "Folder",
        icon: "create_new_folder",
        onselect: () => onpick("folder"),
      },
    ]);
  }
</script>

<div
  class="shrink-0 w-full mx-auto max-w-(--app-content-max-width) pt-1 pb-3 px-(--md-spec-layout-margin-compact)"
>
  {#if !online || picking}
    <p class="type-body-small text-on-surface-variant px-3 pb-2" role="status">
      {picking
        ? "Adding attachments…"
        : editing
          ? "Offline. This edit will stay on this device."
          : "Offline. Drafts stay here until you quit. Send when reconnected."}
    </p>
  {/if}
  <div class="box flex flex-col bg-surface-container-high text-on-surface">
    {#if editing || replying || showTray}
      <div class="flex flex-col gap-2 pt-3">
        {#if editing || replying}
          <ComposerBanner {editing} {replying} {peerAlias} oncancel={cancelMode} />
        {/if}
        {#if showTray}
          <AttachmentTray
            files={draft.files}
            pending={pasting > 0}
            onopen={(path) => chat.openFilePreview(path)}
            onremove={removeFile}
          />
        {/if}
      </div>
    {/if}

    <div class="flex items-end gap-1 p-2 min-h-(--_height)">
      {#if recordingHere}
        <RecordingBar
          bind:this={recordingBar}
          {recorder}
          onsend={() => void sendRecording()}
          onreview={() => void reviewRecording()}
          ondiscard={() => voice.discard()}
        />
      {:else}
        {#if !editing}
          <IconButton
            title="Attach"
            aria-label="Attach"
            aria-haspopup={IS_MOBILE ? undefined : "menu"}
            disabled={picking}
            onclick={(event) => openAttachMenu(event.currentTarget)}
          >
            <Icon name="add" />
          </IconButton>
        {/if}
        <textarea
          bind:this={field}
          bind:value={draft.text}
          class="field type-body-large"
          class:field-leading={!!editing}
          rows="1"
          placeholder={editing ? "Edit your message" : online ? "Message" : "Write a draft"}
          onkeydown={handleKeydown}
          onpaste={handlePaste}
          aria-label={editing ? "Edit your message" : `Message ${peerAlias}`}
          spellcheck="true"></textarea>
        <IconButton
          title="Animated emoji"
          aria-haspopup="menu"
          onclick={(event) => openEmoji(event.currentTarget)}
        >
          <Icon name="sentiment_satisfied" />
        </IconButton>
        {#if IS_ANDROID && !editing}
          <IconButton
            title="Camera and gallery"
            disabled={picking}
            onclick={() => onpick("camera")}
          >
            <Icon name="photo_camera" />
          </IconButton>
        {/if}
        <!-- The action slot at the end of the bar: record while the field is
             empty and nothing is attached, send once there is something to send. -->
        <div class="flex shrink-0" data-composer-action>
          {#if showRecord}
            <IconButton
              variant="filled"
              title="Record voice message"
              onclick={(event) => void startRecording(event.detail === 0)}
            >
              <Icon name="mic" filled />
            </IconButton>
          {:else}
            <IconButton
              variant="filled"
              title={editing ? "Save edit" : IS_MOBILE ? "Send" : "Send (Enter)"}
              aria-label={editing ? "Save edit" : "Send"}
              disabled={!canSend}
              onclick={send}
            >
              <Icon name={editing ? "check" : "send"} filled />
            </IconButton>
          {/if}
        </div>
      {/if}
    </div>
  </div>
</div>

<Dialog
  bind:open={confirming}
  role="alertdialog"
  headline={discard?.capture ? "Delete this capture?" : "Delete this voice message?"}
  confirmLabel="Delete"
  onconfirm={() => {
    if (discard) draft.removeFile(discard.path);
    confirming = false;
  }}
>
  {discard?.capture
    ? "This is the only copy. It hasn’t been saved to your gallery."
    : "This recording will be deleted from your draft and this device."}
</Dialog>

<style>
  /* One container: as tall as a text field, and as round as a field of that
     height is when fully rounded, so it keeps that corner when it grows. */
  .box {
    --_height: var(--md-comp-outlined-text-field-container-height);
    border-radius: calc(var(--_height) / 2);
    outline: var(--md-comp-outlined-text-field-outline-width) solid transparent;
    outline-offset: calc(-1 * var(--md-comp-outlined-text-field-outline-width));
    transition: outline-color var(--app-motion-spring-fast-effects);
  }
  .box:has(.field:focus-visible) {
    outline-color: var(--md-sys-color-primary);
  }
  .field {
    flex: 1;
    box-sizing: border-box;
    min-inline-size: 0;
    min-block-size: var(--md-comp-icon-button-small-container-height);
    max-block-size: var(--app-composer-field-max-height);
    field-sizing: content;
    margin: 0;
    padding: var(--md-sys-measurement-space100) var(--md-sys-measurement-space50);
    border: 0;
    outline: none;
    resize: none;
    background-color: transparent;
    color: var(--md-sys-color-on-surface);
    caret-color: var(--md-sys-color-primary);
    user-select: text;
  }
  /* No attach button before it (editing): the text takes the field's own inset. */
  .field-leading {
    padding-inline-start: var(--md-sys-measurement-space150);
  }
  .field::placeholder {
    color: var(--md-sys-color-on-surface-variant);
  }
</style>
