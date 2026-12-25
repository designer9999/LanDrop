/**
 * The root store. It composes the slices — devices, messages, drafts, read
 * markers, settings, logs — and owns what spans them: which conversation is
 * open, the conversation list, the open conversation's draft, and the actions
 * that touch more than one slice.
 */
import { buildConversations } from "$lib/chat/conversations";
import type { DiscoveredPeer } from "$lib/platform/types";
import { DevicesState } from "./devices.svelte";
import { ActiveDraft, DraftsState } from "./drafts.svelte";
import { LogsState } from "./logs.svelte";
import { MessagesState } from "./messages.svelte";
import { ReadMarkersState } from "./read-markers.svelte";
import { SettingsState } from "./settings.svelte";

export class AppState {
  readonly devices = new DevicesState();
  readonly drafts = new DraftsState();
  readonly messages: MessagesState = new MessagesState(() =>
    this.drafts.reconcile((id) => this.messages.get(id)),
  );
  readonly readMarkers = new ReadMarkersState();
  readonly settings = new SettingsState();
  readonly logs = new LogsState();

  /**
   * What was saved has been read, or cannot be. Until then an app without
   * conversations is one that does not know them yet, not a new one.
   */
  restored = $state(false);

  // ── What is on screen ──
  activeView = $state<"transfer" | "settings">("transfer");
  /** The open conversation's device; null while none is open. */
  activeDeviceId = $state<string | null>(null);
  /** Search text and starred filter of the open conversation. */
  messageSearch = $state("");
  starredOnly = $state(false);
  /** This build's version; a placeholder until the backend reports it at startup. */
  appVersion = $state("1.0.0");

  // ── Derived across slices ──
  readonly activeDevice = $derived(this.devices.get(this.activeDeviceId) ?? null);
  readonly activeDeviceOnline = $derived(this.activeDevice?.online ?? false);
  // Keep the history pass independent of draft keystrokes.
  readonly #threads = $derived(
    buildConversations(
      this.devices.all,
      this.messages.all,
      this.readMarkers.lastReadAt,
      this.activeView === "transfer" ? this.activeDeviceId : null,
    ),
  );
  readonly conversations = $derived.by(() => {
    const drafts = this.devices.all
      .filter(
        ({ id, online }) =>
          !online &&
          !this.drafts.isEmpty(id) &&
          !this.#threads.some(({ device }) => device.id === id),
      )
      .map((device) => ({ device, last: undefined, unread: 0 }));
    return [...this.#threads, ...drafts];
  });
  readonly totalUnread = $derived(
    this.conversations.reduce((sum, conversation) => sum + conversation.unread, 0),
  );
  /** The draft the composer edits: always the open conversation's. */
  readonly draft = new ActiveDraft(
    this.drafts,
    () => this.activeDeviceId,
    (id) => this.messages.get(id),
  );

  // A deliberate Back to the list must survive the next discovery event.
  #choosingDevice = false;

  /**
   * A device was discovered, or discovered again by another route. The first
   * device that appears is opened when nothing else is — unless files are
   * waiting for the user to choose a recipient.
   */
  upsertDevice(peer: Omit<DiscoveredPeer, "port">) {
    this.devices.upsert(peer);
    this.autoOpen(peer.id);
  }

  autoOpen(id: string) {
    if (
      !this.#choosingDevice &&
      this.activeView === "transfer" &&
      !this.activeDeviceId &&
      this.drafts.isEmpty(null)
    ) {
      this.setActiveDevice(id, { adoptUnassigned: false });
    }
  }

  showDeviceList() {
    this.setActiveDevice(null);
    this.#choosingDevice = true;
  }

  /** Open a conversation. Offline history and local drafts stay available. */
  setActiveDevice(id: string | null, { adoptUnassigned = true } = {}) {
    const nextId = this.devices.get(id)?.id ?? null;
    if (nextId !== this.activeDeviceId && this.activeDeviceId) this.markRead(this.activeDeviceId);
    if (adoptUnassigned && nextId) this.drafts.adoptUnassigned(nextId);
    this.#choosingDevice = false;
    this.activeDeviceId = nextId;
    this.messageSearch = "";
    this.starredOnly = false;
    this.readMarkers.enter(nextId);
    if (nextId) this.markRead(nextId);
  }

  /**
   * Show a conversation, from wherever the app is (a list row, a notification).
   * Drafts belong to their own conversation, so switching never discards or
   * retargets anything. False when the device is no longer known.
   */
  openConversation(peerId: string, adoptUnassigned = true): boolean {
    if (!this.devices.get(peerId)) return false;
    this.activeView = "transfer";
    this.setActiveDevice(peerId, { adoptUnassigned });
    return true;
  }

  /** Advance a conversation's read marker to its newest message. */
  markRead(peerId: string) {
    this.readMarkers.advance(peerId, this.messages.latestTimestamp(peerId));
  }

  /** Forget a conversation: its messages and read marker, and the device itself once offline. */
  forgetConversation(id: string) {
    this.#forgetHistory(id);
    const device = this.devices.get(id);
    if (device && !device.online) this.#removeDevice(id);
  }

  /**
   * Forget a device: the device, its messages, draft and read marker. Nothing
   * is left for a restart to rebuild a placeholder conversation from.
   */
  forgetDevice(id: string) {
    this.#forgetHistory(id);
    this.#removeDevice(id);
  }

  #forgetHistory(id: string) {
    this.messages.forget(id);
    this.readMarkers.forget(id);
  }

  #removeDevice(id: string) {
    this.devices.remove(id);
    this.drafts.forget(id);
    if (this.activeDeviceId === id) this.setActiveDevice(null);
  }
}

let instance: AppState | null = null;

export function getAppState(): AppState {
  if (!instance) instance = new AppState();
  return instance;
}
