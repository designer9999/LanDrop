/**
 * Long-press for touch: fires once a finger has rested on an element for the
 * delay. Lifting the finger or dragging it away cancels. Wire `down`, `move`
 * and `cancel` to pointerdown, pointermove and pointerup/pointercancel.
 */
export interface LongPressOptions {
  delayMs?: number;
  /** A finger never rests perfectly still; only movement beyond this cancels. */
  slopPx?: number;
}

type Point = Pick<PointerEvent, "clientX" | "clientY">;

export class LongPress {
  readonly #onLongPress: (x: number, y: number) => void;
  readonly #delayMs: number;
  readonly #slopPx: number;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #start = { x: 0, y: 0 };

  constructor(onLongPress: (x: number, y: number) => void, options: LongPressOptions = {}) {
    this.#onLongPress = onLongPress;
    this.#delayMs = options.delayMs ?? 450;
    this.#slopPx = options.slopPx ?? 10;
  }

  readonly down = (event: Point & Pick<PointerEvent, "pointerType">) => {
    // A mouse has a right button for this.
    if (event.pointerType !== "touch") return;
    clearTimeout(this.#timer);
    this.#start = { x: event.clientX, y: event.clientY };
    this.#timer = setTimeout(() => this.#onLongPress(this.#start.x, this.#start.y), this.#delayMs);
  };

  readonly move = (event: Point) => {
    const moved = Math.hypot(event.clientX - this.#start.x, event.clientY - this.#start.y);
    if (moved > this.#slopPx) this.cancel();
  };

  readonly cancel = () => {
    clearTimeout(this.#timer);
  };
}
