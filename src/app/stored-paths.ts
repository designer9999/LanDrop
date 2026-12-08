/**
 * Re-link received attachments whose saved path no longer exists but whose
 * file sits in the receive folder that is configured now (the folder was
 * moved, or history came from another machine).
 *
 * The history has no cap, so the walk is kept cheap. A file the history
 * already places where the receive folder would put it is not asked about at
 * all: there is nowhere else to look. The rest are asked about newest first,
 * each path once and a few at a time, and everything found is re-linked in a
 * single change to the history.
 */
import type { AppState } from "$lib/state/app-state.svelte";
import type { MessageAttachment } from "$lib/state/model";
import { joinReceivePath } from "$lib/utils/file-utils";

/** How many attachments are looked into at once. */
export const REPAIR_BATCH = 16;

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

interface Lookup {
  id: string;
  path: string;
  /** Where the file would be in the receive folder. */
  relinked: string;
}

/** Received attachments that may have moved, newest first. */
function lookups(app: AppState): Lookup[] {
  const found: Lookup[] = [];
  const messages = app.messages.all;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.direction !== "received" || !message.attachments?.length) continue;

    const folder = (
      app.devices.get(message.peerId)?.outFolder ??
      app.settings.receiveOptions.outFolder ??
      ""
    ).trim();
    if (!folder) continue;

    for (const attachment of message.attachments) {
      for (const candidate of candidates(attachment)) {
        const relinked = joinReceivePath(folder, candidate.name);
        // Already where the receive folder puts it: there is nowhere else to look.
        if (relinked === candidate.path) continue;
        found.push({ id: message.id, path: candidate.path, relinked });
      }
    }
  }
  return found;
}

/** Resolves with the number of attachments that were re-linked. */
export async function repairStoredMessagePaths(
  app: AppState,
  fileExists: (path: string) => Promise<boolean>,
  batch = REPAIR_BATCH,
): Promise<number> {
  // Each path is asked about once, however many messages show it.
  const asked = new Map<string, Promise<boolean>>();
  const exists = (path: string) => {
    let answer = asked.get(path);
    if (!answer) {
      answer = fileExists(path);
      asked.set(path, answer);
    }
    return answer;
  };

  const moves = new Map<string, Map<string, string>>();
  let repaired = 0;
  const pending = lookups(app);
  for (let start = 0; start < pending.length; start += batch) {
    const group = pending.slice(start, start + batch);
    const moved = await Promise.all(
      group.map(async ({ path, relinked }) => !(await exists(path)) && (await exists(relinked))),
    );
    group.forEach(({ id, path, relinked }, index) => {
      if (!moved[index]) return;
      const paths = moves.get(id) ?? new Map<string, string>();
      paths.set(path, relinked);
      moves.set(id, paths);
      repaired += 1;
    });
  }
  app.messages.updateAttachmentPaths(moves);
  return repaired;
}
