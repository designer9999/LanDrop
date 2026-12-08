import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  it("drops a pending save when cancelled", async () => {
    const { autosave, save, change } = setup();
    autosave.begin(true);
    change("a");
    autosave.cancel();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).not.toHaveBeenCalled();
  });
});
