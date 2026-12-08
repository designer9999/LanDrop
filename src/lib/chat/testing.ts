/**
 * Test doubles for the chat logic: a ChatPorts whose every call is recorded and
 * whose answers a test can change, and a small conversation to use it in.
 */
import { vi } from "vitest";
import type { DiscoveredPeer } from "$lib/platform/types";
import { AppState } from "$lib/state/app-state.svelte";
import { ChatController } from "./chat-controller";
import type { ChatPorts } from "./ports";

export const laptop: DiscoveredPeer = {
  id: "laptop",
  alias: "Laptop",
  device_type: "desktop",
  ip: "192.168.1.10",
  port: 53318,
};
export const phone: DiscoveredPeer = { ...laptop, id: "phone", alias: "Phone", ip: "192.168.1.11" };

/** The outside world as a test sets it: change a field and the ports answer accordingly. */
export interface FakeWorld {
  /** Whether the user is looking at the window. */
  focused: boolean;
  /** The monotonic clock, in milliseconds. */
  now: number;
  /** An app update is downloading or installing. */
  updating: boolean;
  /** A voice note is recording or playing. */
  audioBusy?: boolean;
}

export function fakePorts(world: FakeWorld = { focused: false, now: 0, updating: false }) {
  let saved = 0;
  const ports = {
    sendText: vi.fn<ChatPorts["sendText"]>(async () => ({ status: "delivered" })),
    sendFiles: vi.fn<ChatPorts["sendFiles"]>(async () => ({ status: "delivered" })),
    sendChatEvent: vi.fn<ChatPorts["sendChatEvent"]>(async () => ({ status: "delivered" })),
    cancelTransfer: vi.fn<ChatPorts["cancelTransfer"]>(async () => true),
    windowFocused: vi.fn<ChatPorts["windowFocused"]>(() => world.focused),
    showWindow: vi.fn<ChatPorts["showWindow"]>(async () => {}),
    notice: vi.fn<ChatPorts["notice"]>(),
    playSound: vi.fn<ChatPorts["playSound"]>(),
    nativeNotification: vi.fn<ChatPorts["nativeNotification"]>(async () => {}),
    now: vi.fn<ChatPorts["now"]>(() => world.now),
    updateInProgress: vi.fn<ChatPorts["updateInProgress"]>(() => world.updating),
    saveVoiceNote: vi.fn<ChatPorts["saveVoiceNote"]>(
      async (_data, mime) =>
        `C:\\data\\voice\\voice-note-${(saved += 1)}.${mime.includes("webm") ? "weba" : "m4a"}`,
    ),
    audioBusy: vi.fn<ChatPorts["audioBusy"]>(() => world.audioBusy ?? false),
  } satisfies ChatPorts;
  return { ports, world };
}

/** Two devices online, the laptop's conversation open, and a controller on fake ports. */
export function setupChat() {
  const app = new AppState();
  const { ports, world } = fakePorts();
  const controller = new ChatController(app, ports);
  app.upsertDevice(laptop);
  app.upsertDevice(phone);
  app.setActiveDevice(laptop.id);
  return { app, controller, ports, world };
}

/** A promise a test settles by hand, to stand at a point in the middle of a send. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
