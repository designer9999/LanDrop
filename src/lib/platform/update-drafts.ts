/** Android replaces the running app when an update succeeds. Save drafts only for that exit. */
import { sanitizeVoiceMeta } from "$lib/audio/voice";
import type { AppState } from "$lib/state/app-state.svelte";
import type { DraftsState } from "$lib/state/drafts.svelte";
import type { Draft, SelectedFile } from "$lib/state/model";
import { invokeCommand } from "./bridge";
import { getFileInfo } from "./files";

function clearBackup(cancelled: boolean) {
  return invokeCommand<void>("plugin:file-helper|clearUpdateDrafts", { cancelled });
}

export async function saveUpdateDrafts(drafts: DraftsState) {
  const before = drafts.byPeer;
  const pending = Object.entries(before).filter(([id]) => !drafts.isEmpty(id));
  if (!pending.length) return;

  await invokeCommand<void>("plugin:file-helper|saveUpdateDrafts", {
    json: JSON.stringify(Object.fromEntries(pending)),
  });
  // A late attachment or an incoming deletion can change a reply during a long copy.
  if (before !== drafts.byPeer) {
    await clearBackup(true);
    throw new Error("A draft changed while saving. Try again.");
  }
  return () => clearBackup(true);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function restoreFile(raw: unknown): Promise<SelectedFile> {
  if (!record(raw) || typeof raw.path !== "string") throw new Error("Invalid draft attachment");
  // The plugin has already verified that each path is in private attachment storage.
  // Re-read metadata because transient picker URIs now point to durable copies.
  const info = await getFileInfo(raw.path);
  if (!info || info.type === "folder") throw new Error("Draft attachment unavailable");
  const voice = sanitizeVoiceMeta(raw.voice);
  return voice
    ? { path: raw.path, info, voice }
    : { path: raw.path, info, mediaSource: raw.mediaSource === "capture" ? "capture" : "library" };
}

export async function restoreUpdateDrafts(app: AppState) {
  const { json } = await invokeCommand<{ json?: string }>("plugin:file-helper|loadUpdateDrafts");
  if (!json) return;
  const saved: unknown = JSON.parse(json);
  if (!record(saved)) throw new Error("Invalid update drafts");

  // Validate the whole batch before replacing any composer state. Never move a draft
  // to another conversation, even if its recipient is currently offline.
  const restored: Record<string, Draft> = Object.create(null);
  for (const [id, raw] of Object.entries(saved)) {
    if (id && !app.devices.get(id)) throw new Error("Draft recipient unavailable");
    if (!record(raw) || typeof raw.text !== "string" || !Array.isArray(raw.files)) {
      throw new Error("Invalid update draft");
    }
    const draft: Draft = { text: raw.text, files: await Promise.all(raw.files.map(restoreFile)) };
    if (typeof raw.editingId === "string") {
      draft.editingId = raw.editingId;
      if (typeof raw.stash === "string") draft.stash = raw.stash;
    } else if (typeof raw.replyTo === "string") draft.replyTo = raw.replyTo;
    restored[id] = draft;
  }
  if (app.drafts.hasAny) throw new Error("There are new drafts");
  app.drafts.byPeer = restored;
  app.drafts.reconcile((id) => app.messages.get(id));
  await clearBackup(false);
}
