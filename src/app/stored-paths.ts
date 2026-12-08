/**
 * Re-link received attachments whose saved path no longer exists but whose
 * file sits in the receive folder that is configured now (the folder was
 * moved, or history came from another machine).
 */
import type { AppState } from "$lib/state/app-state.svelte";
import type { MessageAttachment } from "$lib/state/model";
import { joinReceivePath } from "$lib/utils/file-utils";

/** An attachment and, for a folder, the files inside it. */
function candidates(attachment: MessageAttachment): Array<{ name: string; path: string }> {
  return [
    { name: attachment.name, path: attachment.path },
    ...(Array.isArray(attachment.children) ? attachment.children : []).map((child) => ({
      name: child.name,
      path: child.path,
    })),
  ];
}

/** Resolves with the number of attachments that were re-linked. */
export async function repairStoredMessagePaths(
  app: AppState,
  fileExists: (path: string) => Promise<boolean>,
): Promise<number> {
  let repaired = 0;
  for (const message of app.messages.all) {
    if (message.direction !== "received" || !message.attachments?.length) continue;

    const folder = (
      app.devices.get(message.peerId)?.outFolder ??
      app.settings.receiveOptions.outFolder ??
      ""
    ).trim();
    if (!folder) continue;

    for (const attachment of message.attachments) {
      for (const candidate of candidates(attachment)) {
        if (await fileExists(candidate.path)) continue;

        const relinked = joinReceivePath(folder, candidate.name);
        if (!(await fileExists(relinked))) continue;

        app.messages.updateAttachmentPath(message.id, candidate.path, relinked);
        repaired += 1;
      }
    }
  }
  return repaired;
}
