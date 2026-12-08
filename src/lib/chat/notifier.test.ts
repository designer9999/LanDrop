import { describe, expect, it } from "vitest";
import { AppState } from "$lib/state/app-state.svelte";
import { Notifier } from "./notifier";
import { fakePorts, laptop } from "./testing";

function setup() {
  const app = new AppState();
  const { ports, world } = fakePorts();
  app.upsertDevice(laptop);
  return { app, ports, world, notifier: new Notifier(app, ports) };
}

const target = { kind: "peer", peerId: laptop.id } as const;

describe("a message arrives", () => {
  it("chimes and raises a native notification while the window is in the background", () => {
    const { notifier, ports } = setup();
    notifier.messageArrived(laptop.id, "hello");
    expect(ports.playSound).toHaveBeenCalledOnce();
    expect(ports.nativeNotification).toHaveBeenCalledExactlyOnceWith("Laptop", "hello", target);
  });

  it("only chimes while the user is looking at the app", () => {
    const { notifier, ports, world } = setup();
    world.focused = true;
    notifier.messageArrived(laptop.id, "hello");
    expect(ports.playSound).toHaveBeenCalledOnce();
    expect(ports.nativeNotification).not.toHaveBeenCalled();
  });

  it("does not chime over a voice note being recorded or played", () => {
    const { notifier, ports, world } = setup();
    world.audioBusy = true;
    notifier.messageArrived(laptop.id, "hello");
    expect(ports.playSound).not.toHaveBeenCalled();
    // The notification itself still comes.
    expect(ports.nativeNotification).toHaveBeenCalledOnce();
  });

  it("stays silent when notifications are switched off", () => {
    const { app, notifier, ports } = setup();
    app.settings.setNotifications(false);
    notifier.messageArrived(laptop.id, "hello");
    expect(ports.playSound).not.toHaveBeenCalled();
    expect(ports.nativeNotification).not.toHaveBeenCalled();
  });

  it("brings the window to the front only when asked to, whatever the sound setting", () => {
    const { app, notifier, ports } = setup();
    notifier.messageArrived(laptop.id, "hello");
    expect(ports.showWindow).not.toHaveBeenCalled();

    app.settings.setPopOnReceive(true);
    app.settings.setNotifications(false);
    notifier.messageArrived(laptop.id, "hello");
    expect(ports.showWindow).toHaveBeenCalledOnce();
  });

  it("has something to say for an empty body and for a sender it cannot name", () => {
    const { notifier, ports } = setup();
    notifier.messageArrived("unknown-peer", "");
    expect(ports.nativeNotification).toHaveBeenCalledExactlyOnceWith("LanDrop", "New message", {
      kind: "peer",
      peerId: "unknown-peer",
    });
  });

  it("logs a notification the system refused instead of failing", async () => {
    const { app, notifier, ports } = setup();
    ports.nativeNotification.mockRejectedValueOnce("permission denied");
    notifier.messageArrived(laptop.id, "hello");
    await Promise.resolve();
    await Promise.resolve();
    expect(app.logs.entries.at(-1)).toMatchObject({
      level: "warn",
      text: "Notification unavailable: permission denied",
    });
  });
});

describe("a peer reacts to our message", () => {
  it("raises a native notification with a short quote of the message", () => {
    const { notifier, ports } = setup();
    notifier.reactionArrived(laptop.id, "👍", "x".repeat(100));
    expect(ports.nativeNotification).toHaveBeenCalledExactlyOnceWith(
      "Laptop",
      `Reacted 👍 to “${"x".repeat(60)}”`,
      target,
    );
    expect(ports.playSound).not.toHaveBeenCalled();
  });

  it("is not announced while the user is looking at the app, or with notifications off", () => {
    const { app, notifier, ports, world } = setup();
    world.focused = true;
    notifier.reactionArrived(laptop.id, "👍", "lunch?");
    world.focused = false;
    app.settings.setNotifications(false);
    notifier.reactionArrived(laptop.id, "👍", "lunch?");
    expect(ports.nativeNotification).not.toHaveBeenCalled();
  });
});
