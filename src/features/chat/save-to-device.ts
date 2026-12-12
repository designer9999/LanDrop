import { downloadFile } from "$lib/platform/android";
import type { MessageAttachment } from "$lib/state/model";
import { notify } from "$lib/state/snackbar.svelte";
import { errorText } from "$lib/utils/errors";

/** Android: export received attachments to shared storage, stopping at the first that fails. */
export async function saveToDevice(
  attachments: readonly Pick<MessageAttachment, "path" | "type" | "fileCount" | "children">[],
): Promise<void> {
  const files = attachments.flatMap((a) => (a.type === "folder" ? (a.children ?? []) : [a]));
  if (files.length === 0) return notify("No files are listed for this folder");
  let saved = 0;
  for (const file of files) {
    try {
      await downloadFile(file.path);
      saved++;
    } catch (error) {
      notify("Saved " + saved + " of " + files.length + ". " + errorText(error));
      return;
    }
  }
  const partial = attachments.some((a) => (a.fileCount ?? 0) > (a.children?.length ?? 0));
  notify(
    partial
      ? "Saved the " + saved + " listed files only"
      : saved === 1
        ? "File saved"
        : "Saved " + saved + " files",
  );
}
