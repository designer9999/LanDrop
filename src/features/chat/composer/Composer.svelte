<!--
  Composer for the open conversation: reply/edit banner, attachment tray,
  auto-growing field and the action button. Paste accepts any mix of images
  and copied files; Enter sends, Shift+Enter adds a line, ↑ edits your last
  message, Esc cancels a reply or edit.
-->
<script lang="ts">
  import Icon from "$lib/ui/Icon.svelte";
  import AttachmentTray from "./AttachmentTray.svelte";
  import ComposerBanner from "./ComposerBanner.svelte";
  import { getClipboardFiles, saveClipboardImage } from "$lib/platform/clipboard";
  import { getFileInfo } from "$lib/platform/files";
  import { IS_MOBILE } from "$lib/platform/platform";
  import { getAppState } from "$lib/state/app-state.svelte";
  import { notify } from "$lib/state/snackbar.svelte";
  import { menu } from "$lib/ui/menu-state.svelte";
  import { getChatContext } from "../chat-context";
  import { attachPaste, clipboardMedia } from "./paste";

  interface Props {
    peerAlias: string;
    onpickfiles: () => void;
    onpickfolder: () => void;
    onaddpaths: (paths: string[]) => Promise<void>;
  }

  let { peerAlias, onpickfiles, onpickfolder, onaddpaths }: Props = $props();

  const app = getAppState();
  const draft = app.draft;
  const chat = getChatContext();

  let field: HTMLTextAreaElement | undefined = $state();
  /** Clipboard images that are being saved and are not in the tray yet. */
  let pasting = $state(0);

  const online = $derived(app.activeDeviceOnline);
  const editing = $derived(draft.editing);
  const replying = $derived(draft.replyingTo);
  const hasContent = $derived(!!draft.text.trim() || draft.hasFiles);
  // An edit is applied on this device first, so it can be saved while the peer is offline.
  const canSend = $derived(editing ? !!draft.text.trim() : online && pasting === 0 && hasContent);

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
      await attachPaste(byteItems, {
        copiedPaths: async () => (IS_MOBILE ? [] : getClipboardFiles().catch(() => [])),
        attachPaths: onaddpaths,
        attachBytes: async (blob) => {
          const path = await saveClipboardImage(blob, blob.type);
          app.drafts.addFile(target, path, await getFileInfo(path));
        },
        notify,
      });
    } finally {
      pasting -= byteItems.length;
    }
  }

  function openAttachMenu(anchor: HTMLElement) {
    menu.openAt(anchor, [
      {
        label: IS_MOBILE ? "Photos, videos & files" : "Files",
        icon: "attach_file",
        onselect: onpickfiles,
      },
      { label: "Folder", icon: "create_new_folder", onselect: onpickfolder },
    ]);
  }
</script>

<div class="composer">
  {#if editing || replying}
    <ComposerBanner {editing} {replying} {peerAlias} oncancel={cancelMode} />
  {/if}

  {#if draft.hasFiles && !editing}
    <AttachmentTray
      files={draft.files}
      pending={pasting > 0}
      onopen={(path) => chat.openFilePreview(path)}
      onremove={(path) => draft.removeFile(path)}
    />
  {/if}

  <div class="bar">
    {#if !editing}
      <button
        class="attach"
        onclick={(event) => openAttachMenu(event.currentTarget)}
        disabled={!online}
        aria-label="Attach files"
        title="Attach files"
      >
        <Icon name="add" size={24} />
      </button>
    {/if}
    <div class="field-wrap">
      <textarea
        bind:this={field}
        bind:value={draft.text}
        class="field"
        rows="1"
        placeholder={editing
          ? "Edit your message"
          : online
            ? `Message ${peerAlias}`
            : `${peerAlias} is offline`}
        disabled={!online && !editing && !draft.text}
        onkeydown={handleKeydown}
        onpaste={handlePaste}
        aria-label="Message"
        spellcheck="true"></textarea>
    </div>
    <!-- The action slot at the end of the bar. Send is the only action today; a
         record button for voice notes belongs here, beside send (shown in its
         place while there is nothing to send). -->
    <button
      class="send"
      class:send-ready={canSend}
      disabled={!canSend}
      onclick={send}
      aria-label={editing ? "Save edit" : "Send"}
      title={editing ? "Save edit (Enter)" : "Send (Enter)"}
    >
      <Icon name={editing ? "check" : "send"} size={22} />
    </button>
  </div>
</div>

<style>
  .composer {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 6px 12px 12px;
    max-width: 920px;
    width: 100%;
    margin: 0 auto;
    box-sizing: border-box;
  }
  .bar {
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  .attach {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 48px;
    height: 48px;
    border: none;
    border-radius: 16px;
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
    cursor: pointer;
    transition: border-radius var(--md-spring-fast-spatial-dur) var(--md-spring-fast-spatial);
  }
  .attach:hover:not(:disabled) {
    border-radius: 24px;
  }
  .attach:disabled {
    opacity: 0.38;
    cursor: default;
  }
  .field-wrap {
    flex: 1;
    min-width: 0;
    display: flex;
    border-radius: 24px;
    background: var(--md-sys-color-surface-container-high);
    transition: box-shadow 160ms ease-out;
  }
  .field-wrap:focus-within {
    box-shadow: inset 0 0 0 2px var(--md-sys-color-primary);
  }
  .field {
    flex: 1;
    min-height: 48px;
    max-height: 200px;
    field-sizing: content;
    padding: 13px 18px;
    border: none;
    outline: none;
    resize: none;
    background: transparent;
    color: var(--md-sys-color-on-surface);
    font: inherit;
    font-size: 14.5px;
    line-height: 22px;
    user-select: text;
  }
  .field::placeholder {
    color: var(--md-sys-color-on-surface-variant);
  }
  .field:focus-visible {
    outline: none;
  }
  .send {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 48px;
    height: 48px;
    border: none;
    border-radius: 24px;
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface-variant);
    cursor: default;
    transition:
      border-radius var(--md-spring-fast-spatial-dur) var(--md-spring-fast-spatial),
      background-color var(--md-spring-fast-effects-dur) var(--md-spring-fast-effects),
      color var(--md-spring-fast-effects-dur) var(--md-spring-fast-effects),
      transform var(--md-spring-fast-spatial-dur) var(--md-spring-fast-spatial);
  }
  .send-ready {
    border-radius: 16px;
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    cursor: pointer;
  }
  .send-ready:hover {
    border-radius: 24px;
  }
  .send-ready:active {
    transform: scale(0.92);
  }
</style>
