/** Which attachment files the message history still refers to (no runes — unit-testable). */
import type { MessageEntry } from "$lib/state/model";

/** Every distinct attachment path (including folder children) in `messages`. */
function collectAttachmentPaths(messages: readonly MessageEntry[]): string[] {
  const paths = new Set<string>();
  for (const message of messages) {
    for (const attachment of message.attachments ?? []) {
      if (attachment.path) paths.add(attachment.path);
      for (const child of attachment.children ?? []) {
        if (child.path) paths.add(child.path);
      }
    }
  }
  return [...paths];
}

/**
 * Attachment paths that `next` no longer needs: those of messages that changed
 * or disappeared since `previous`, unless another message still shows the
 * file, or a failed send still has to find it to retry.
 */
export function unreferencedAttachmentPaths(
  previous: readonly MessageEntry[],
  next: readonly MessageEntry[],
): string[] {
  const current = new Set(next);
  const changed = previous.filter((m) => m.attachments?.length && !current.has(m));
  if (changed.length === 0) return [];
  const shown = new Set(collectAttachmentPaths(next));
  for (const message of next) for (const path of message.sendPaths ?? []) shown.add(path);
  return collectAttachmentPaths(changed).filter((path) => !shown.has(path));
}

/** The paths among `paths` that no message in `messages` shows as an attachment. */
export function pathsNotShown(
  paths: readonly string[],
  messages: readonly MessageEntry[],
): string[] {
  const shown = new Set(collectAttachmentPaths(messages));
  return paths.filter((path) => !shown.has(path));
}
