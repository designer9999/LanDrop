import type { MessageProgress } from "$lib/state/model";
import { fileSizeStr } from "$lib/utils/file-utils";

/** Receivers learn sizes file by file. Their byte total is only final for a single file. */
export function transferSummary(p: MessageProgress, sending: boolean) {
  const byFile = !sending && p.totalFiles > 1;
  const max = byFile ? p.totalFiles : p.total;
  const value = max > 0 ? Math.min(max, byFile ? p.files : p.bytes) : undefined;
  const count = p.totalFiles > 1 ? p.files + "/" + p.totalFiles + " files" : "";
  const percent = value === undefined ? "" : Math.floor((value / max) * 100) + "%";
  const amount = fileSizeStr(p.bytes) + (byFile || !p.total ? "" : " of " + fileSizeStr(p.total));
  const speed = p.rateBps ? fileSizeStr(Math.round(p.rateBps)) + "/s" : "";
  const verb = sending ? "Sending" : "Receiving";
  return {
    max: max || 1,
    value,
    label: [verb, byFile ? count : percent].filter(Boolean).join(" "),
    details: [amount, !byFile && count, speed].filter(Boolean).join(" · "),
  };
}
