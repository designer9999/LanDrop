/** Menu entries for a message: one source for right-click, long-press and the ⋮ button. */
import { downloadFile } from "$lib/platform/android";
import { copyImageToClipboard, copyToClipboard } from "$lib/platform/clipboard";
import { openFile, showInExplorer } from "$lib/platform/files";
import { IS_MOBILE } from "$lib/platform/platform";
import type { AppState } from "$lib/state/app-state.svelte";
import { QUICK_REACTIONS, type MessageAttachment, type MessageEntry } from "$lib/state/model";
import { notify } from "$lib/state/snackbar.svelte";
import { menu, MENU_DIVIDER, type MenuEntry } from "$lib/ui/menu-state.svelte";
import { errorText } from "$lib/utils/errors";
import type { ChatContext } from "./chat-context";

/** Android: export received attachments to shared storage, stopping at the first that fails. */
async function saveToDevice(attachments: readonly MessageAttachment[]): Promise<void> {
  for (const attachment of attachments) {
    try {
      await downloadFile(attachment.path);
    } catch (error) {
      notify(`Save failed: ${errorText(error)}`);
      return;
    }
  }
  notify(attachments.length > 1 ? `Saved ${attachments.length} items` : "Saved");
}

export function messageMenuEntries(
  message: MessageEntry,
  app: AppState,
  chat: ChatContext,
): MenuEntry[] {
  const { controller } = chat;
  const mine = message.direction === "sent";
  const online = app.devices.get(message.peerId)?.online ?? false;
  const attachments = message.attachments ?? [];
  const single = attachments.length === 1 ? attachments[0] : null;
  const entries: MenuEntry[] = [];

  if (message.deleted) {
    entries.push({
      kind: "item",
      label: "Remove from this device",
      icon: "delete",
      onselect: () => controller.deleteForMe(message.id),
    });
    return entries;
  }

  if (message.status !== "sending" && message.status !== "receiving") {
    entries.push({
      kind: "reactions",
      reactions: QUICK_REACTIONS,
      selected: message.reactions?.mine,
      onreact: (emoji) => void controller.react(message.id, emoji),
    });
  }

  entries.push({
    kind: "item",
    label: "Reply",
    icon: "reply",
    onselect: () => {
      app.draft.setReplyTo(message.id);
      chat.focusComposer();
    },
  });

  if (message.text) {
    entries.push({
      kind: "item",
      label: "Copy text",
      icon: "content_copy",
      onselect: () => {
        const selection = window.getSelection()?.toString();
        copyToClipboard(selection || message.text).then(
          () => notify(selection ? "Copied selection" : "Copied"),
          (error) => notify(`Couldn't copy: ${errorText(error)}`),
        );
      },
    });
  }

  if (single?.type === "image" && !IS_MOBILE) {
    entries.push({
      kind: "item",
      label: "Copy image",
      icon: "image",
      onselect: () => {
        copyImageToClipboard(single.path).then(
          () => notify("Image copied"),
          (error) => notify(`Couldn't copy image: ${errorText(error)}`),
        );
      },
    });
  }

  if (mine && message.text && message.status !== "sending") {
    entries.push({
      kind: "item",
      label: "Edit",
      icon: "edit",
      hint: "↑",
      onselect: () => {
        app.draft.startEditing(message.id);
        chat.focusComposer();
      },
    });
  }

  const others = app.devices.online.filter((d) => d.id !== message.peerId);
  if (
    (message.text || attachments.length > 0) &&
    others.length > 0 &&
    message.status !== "receiving"
  ) {
    entries.push({
      kind: "item",
      label: "Forward",
      icon: "forward",
      onselect: () => {
        const { innerWidth, innerHeight } = window;
        menu.open(
          innerWidth / 2 - 110,
          innerHeight / 3,
          others.map((target) => ({
            kind: "item",
            label: target.alias,
            icon: target.deviceType === "mobile" ? "smartphone" : "computer",
            onselect: () => void controller.forward(message.id, target.id),
          })),
        );
      },
    });
  }

  if (attachments.length > 0 && message.status !== "receiving") {
    if (IS_MOBILE) {
      if (!mine) {
        entries.push({
          kind: "item",
          label: attachments.length > 1 ? "Save all" : "Save",
          icon: "download",
          onselect: () => void saveToDevice(attachments),
        });
      }
    } else {
      if (single) {
        entries.push({
          kind: "item",
          label: "Open",
          icon: "open_in_new",
          onselect: () =>
            void openFile(single.path).catch((error) => notify(`Open failed: ${errorText(error)}`)),
        });
      }
      entries.push({
        kind: "item",
        label: "Show in folder",
        icon: "folder_open",
        onselect: () =>
          void showInExplorer(attachments[0].path).catch((error) =>
            notify(`Couldn't show the file: ${errorText(error)}`),
          ),
      });
    }
  }

  entries.push({
    kind: "item",
    label: message.starred ? "Unstar" : "Star",
    icon: message.starred ? "star" : "star_outline",
    onselect: () => app.messages.toggleStar(message.id),
  });

  entries.push(MENU_DIVIDER);

  if (mine && message.status === "failed") {
    entries.push({
      kind: "item",
      label: "Retry",
      icon: "refresh",
      disabled: !online,
      onselect: () => void controller.retry(message.id),
    });
  }
  if (mine && message.status === "sending" && message.sendPaths?.length) {
    entries.push({
      kind: "item",
      label: "Cancel transfer",
      icon: "cancel",
      onselect: () => void controller.cancel(message.id),
    });
  }

  entries.push({
    kind: "item",
    label: "Delete for me",
    icon: "delete",
    onselect: () => controller.deleteForMe(message.id),
  });
  if (mine && message.status !== "failed") {
    entries.push({
      kind: "item",
      label: "Delete for everyone",
      icon: "delete_forever",
      danger: true,
      disabled: !online,
      onselect: () => void controller.deleteForEveryone(message.id),
    });
  }
  return entries;
}
