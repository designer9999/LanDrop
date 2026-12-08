import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LongPress } from "./long-press";

const touch = (clientX: number, clientY: number) => ({ pointerType: "touch", clientX, clientY });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("LongPress", () => {
  it("fires where the finger went down once it has rested long enough", () => {
    const onLongPress = vi.fn();
    const press = new LongPress(onLongPress);
    press.down(touch(40, 90));
    vi.advanceTimersByTime(449);
    expect(onLongPress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onLongPress).toHaveBeenCalledExactlyOnceWith(40, 90);
  });

  it("is a tap, not a long-press, when the finger lifts first", () => {
    const onLongPress = vi.fn();
    const press = new LongPress(onLongPress);
    press.down(touch(40, 90));
    vi.advanceTimersByTime(200);
    press.cancel();
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("tolerates the small movement of a resting finger", () => {
    const onLongPress = vi.fn();
    const press = new LongPress(onLongPress);
    press.down(touch(40, 90));
    press.move({ clientX: 46, clientY: 98 }); // exactly 10 px away
    vi.advanceTimersByTime(450);
    expect(onLongPress).toHaveBeenCalledOnce();
  });

  it("is a scroll, not a long-press, when the finger moves away", () => {
    const onLongPress = vi.fn();
    const press = new LongPress(onLongPress);
    press.down(touch(40, 90));
    press.move({ clientX: 40, clientY: 101 });
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("leaves the mouse and the pen to the context menu", () => {
    const onLongPress = vi.fn();
    const press = new LongPress(onLongPress);
    press.down({ pointerType: "mouse", clientX: 1, clientY: 1 });
    press.down({ pointerType: "pen", clientX: 1, clientY: 1 });
    vi.advanceTimersByTime(1000);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("counts only the latest press when a second finger comes down", () => {
    const onLongPress = vi.fn();
    const press = new LongPress(onLongPress, { delayMs: 100 });
    press.down(touch(1, 1));
    vi.advanceTimersByTime(60);
    press.down(touch(5, 5));
    vi.advanceTimersByTime(60);
    expect(onLongPress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(40);
    expect(onLongPress).toHaveBeenCalledExactlyOnceWith(5, 5);
  });
});
