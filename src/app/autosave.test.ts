import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportAppState } from "$lib/persistence/snapshot";
import { AppState } from "$lib/state/app-state.svelte";
import type { PersistedAppState } from "$lib/state/model";
import { Autosave } from "./autosave.svelte";

function setup() {
  let text = "first";
  const snapshot = () => ({ version: 2, text }) as unknown as PersistedAppState;
  const save = vi.fn(async (_snapshot: PersistedAppState) => {});
  const onError = vi.fn();
  const autosave = new Autosave({ snapshot, save, onError });
  return {
    autosave,
    save,
    onError,
    /** Change the state and let the effect that follows it run. */
    change(next: string) {
      text = next;
      autosave.check();
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Autosave", () => {
  it("writes nothing before the stored state has been read", async () => {
    const { autosave, save, change } = setup();
    change("typed during startup");
    await vi.advanceTimersByTimeAsync(1000);
    await autosave.flush();
    expect(save).not.toHaveBeenCalled();
  });

  it("writes nothing for the rest of the session when the stored state could not be read", async () => {
    const { autosave, save, change } = setup();
    autosave.begin(false);
    change("new message");
    await vi.advanceTimersByTimeAsync(1000);
    await autosave.flush();
    expect(autosave.ready).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it("does not write state that is already what was read", async () => {
    const { autosave, save } = setup();
    autosave.begin(true);
    autosave.check();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).not.toHaveBeenCalled();
  });

  it("saves a burst of changes once, shortly after the last one", async () => {
    const { autosave, save, change } = setup();
    autosave.begin(true);
    change("a");
    await vi.advanceTimersByTimeAsync(200);
    change("ab");
    await vi.advanceTimersByTimeAsync(299);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledExactlyOnceWith({ version: 2, text: "ab" });
  });

  it("flushes at once, in place of the pending save", async () => {
    const { autosave, save, change } = setup();
    autosave.begin(true);
    change("closing");
    await autosave.flush();
    expect(save).toHaveBeenCalledExactlyOnceWith({ version: 2, text: "closing" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledOnce();
  });

  it("reports a save that failed, and lets a flush fail loudly", async () => {
    const { autosave, save, onError, change } = setup();
    autosave.begin(true);
    save.mockRejectedValue(new Error("disk full"));
    change("a");
    await vi.advanceTimersByTimeAsync(300);
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error("disk full"));
    // The updater must know the state is not on disk before it closes the app.
    await expect(autosave.flush()).rejects.toThrow("disk full");
  });

  it("does not save the snapshot for a change to messages alone: the history writer has those", async () => {
    const app = new AppState();
    app.upsertDevice({ id: "laptop", alias: "Laptop", device_type: "desktop", ip: "192.168.1.10" });
    const save = vi.fn(async (_snapshot: PersistedAppState) => {});
    const autosave = new Autosave({ snapshot: () => exportAppState(app), save, onError: vi.fn() });
    autosave.begin(true);

    const sent = app.messages.add({ peerId: "laptop", direction: "sent", text: "hi" });
    app.messages.receiveText({ peerId: "phone", text: "hello", id: "m2" });
    app.messages.toggleStar(sent.id);
    app.messages.remove(sent.id);
    autosave.check();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).not.toHaveBeenCalled();

    // A read marker is the snapshot's to save.
    app.markRead("phone");
    autosave.check();
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledOnce();
  });

  it("drops a pending save when cancelled", async () => {
    const { autosave, save, change } = setup();
    autosave.begin(true);
    change("a");
    autosave.cancel();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).not.toHaveBeenCalled();
  });
});
