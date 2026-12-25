import { describe, expect, it } from "vitest";
import {
  anchorOf,
  edgeToExtend,
  extendDown,
  extendUp,
  firstScreen,
  firstVisible,
  growToward,
  includeIndex,
  latestRange,
  openRange,
  resolveAnchor,
  scrollAfterChange,
  type WindowSizes,
} from "./render-window";

const sizes: WindowSizes = { initial: 10, step: 4, max: 20 };
const ids = (count: number) => Array.from({ length: count }, (_, index) => `m${index}`);

describe("latestRange", () => {
  it("shows the newest messages", () => {
    expect(latestRange(100, sizes)).toEqual({ start: 90, end: 100 });
  });

  it("shows everything when there is less than a window", () => {
    expect(latestRange(6, sizes)).toEqual({ start: 0, end: 6 });
    expect(latestRange(0, sizes)).toEqual({ start: 0, end: 0 });
  });
});

describe("openRange", () => {
  it("opens on the newest messages when nothing is unread", () => {
    expect(openRange(100, sizes, -1)).toEqual({ start: 90, end: 100 });
  });

  it("opens on the newest when the first unread is among them", () => {
    expect(openRange(100, sizes, 95)).toEqual({ start: 90, end: 100 });
  });

  it("starts a little before the first unread when it is older than those", () => {
    expect(openRange(100, sizes, 85)).toEqual({ start: 83, end: 93 });
  });

  it("opens with no more than the opening size, even when that leaves out the newest", () => {
    expect(openRange(1000, sizes, 100)).toEqual({ start: 98, end: 108 });
    expect(openRange(90, sizes, 79)).toEqual({ start: 77, end: 87 });
  });

  it("does not reach before the oldest message", () => {
    expect(openRange(100, sizes, 0)).toEqual({ start: 0, end: 10 });
  });
});

describe("firstScreen", () => {
  const even = () => 50;

  it("is the newest messages that fill the view", () => {
    expect(firstScreen({ start: 50, end: 100 }, -1, 600, even)).toEqual({ start: 88, end: 100 });
    // Three tall ones do as well as a dozen lines.
    const tall = (index: number) => (index >= 97 ? 200 : 50);
    expect(firstScreen({ start: 50, end: 100 }, -1, 600, tall)).toEqual({ start: 97, end: 100 });
  });

  it("starts just before the first unread when the view does, and fills it from there", () => {
    expect(firstScreen({ start: 50, end: 100 }, 60, 600, even)).toEqual({ start: 58, end: 72 });
    expect(firstScreen({ start: 60, end: 100 }, 60, 600, even)).toEqual({ start: 60, end: 72 });
  });

  it("starts at the first unread even when only the last one makes them fill the view", () => {
    // Fifteen lines and then a tall one: the newest that fill the view would leave the first out.
    const tallLast = (index: number) => (index === 99 ? 300 : 30);
    expect(firstScreen({ start: 50, end: 100 }, 84, 600, tallLast)).toEqual({
      start: 82,
      end: 100,
    });
  });

  it("shows the newest when the unread ones do not fill the view", () => {
    expect(firstScreen({ start: 50, end: 100 }, 95, 600, even)).toEqual({ start: 88, end: 100 });
  });

  it("is the whole window when that is not enough to fill the view", () => {
    expect(firstScreen({ start: 0, end: 4 }, -1, 600, even)).toEqual({ start: 0, end: 4 });
    expect(firstScreen({ start: 0, end: 4 }, 1, 600, even)).toEqual({ start: 0, end: 4 });
    expect(firstScreen({ start: 0, end: 0 }, -1, 600, even)).toEqual({ start: 0, end: 0 });
  });
});

describe("growToward", () => {
  it("adds older messages first and then newer ones, a few at a time", () => {
    const target = { start: 80, end: 130 };
    const steps = [{ start: 98, end: 110 }];
    for (let next = steps[0]; ; steps.push(next)) {
      const grown = growToward(next, target, 15);
      if (grown === next) break;
      next = grown;
    }
    expect(steps).toEqual([
      { start: 98, end: 110 },
      { start: 83, end: 110 },
      { start: 80, end: 110 },
      { start: 80, end: 125 },
      { start: 80, end: 130 },
    ]);
  });

  it("changes nothing in a window that reaches past the target", () => {
    const wide = { start: 40, end: 140 };
    expect(growToward(wide, { start: 80, end: 130 }, 15)).toBe(wide);
  });

  it("leaves a window alone that has been moved somewhere else", () => {
    const oldest = { start: 0, end: 50 };
    expect(growToward(oldest, { start: 9950, end: 10_000 }, 15)).toBe(oldest);
  });

  it("gets there when messages go or arrive on the way", () => {
    const names = (count: number) => Array.from({ length: count }, (_, index) => `m${index}`);
    for (const change of [
      (ids: string[]) => ids.slice(0, -1),
      (ids: string[]) => ids.slice(1),
      (ids: string[]) => [...ids, "new"],
    ]) {
      let ids = names(100);
      const opening = anchorOf(ids, { start: 50, end: 100 });
      let window = anchorOf(ids, { start: 90, end: 100 });
      ids = change(ids);
      for (let step = 0; ; step += 1) {
        expect(step).toBeLessThan(5);
        const range = resolveAnchor(ids, window, sizes);
        const next = growToward(range, resolveAnchor(ids, opening, sizes), 15);
        if (next === range) break;
        window = anchorOf(ids, next);
      }
      expect(resolveAnchor(ids, window, sizes)).toEqual(resolveAnchor(ids, opening, sizes));
    }
  });
});

describe("extendUp", () => {
  it("adds a step of older messages", () => {
    expect(extendUp({ start: 90, end: 100 }, 100, sizes)).toEqual({ start: 86, end: 100 });
  });

  it("lets the newest go when the window would grow past its maximum", () => {
    expect(extendUp({ start: 80, end: 100 }, 100, sizes)).toEqual({ start: 76, end: 96 });
  });

  it("stops at the oldest message, and changes nothing there", () => {
    expect(extendUp({ start: 2, end: 12 }, 100, sizes)).toEqual({ start: 0, end: 12 });
    const top = { start: 0, end: 12 };
    expect(extendUp(top, 100, sizes)).toBe(top);
  });
});

describe("extendDown", () => {
  it("adds a step of newer messages", () => {
    expect(extendDown({ start: 10, end: 20 }, 100, sizes)).toEqual({ start: 10, end: 24 });
  });

  it("lets the oldest go when the window would grow past its maximum", () => {
    expect(extendDown({ start: 10, end: 30 }, 100, sizes)).toEqual({ start: 14, end: 34 });
  });

  it("stops at the newest message, and changes nothing there", () => {
    expect(extendDown({ start: 85, end: 98 }, 100, sizes)).toEqual({ start: 85, end: 100 });
    const bottom = { start: 90, end: 100 };
    expect(extendDown(bottom, 100, sizes)).toBe(bottom);
  });
});

describe("includeIndex", () => {
  it("keeps a window that already shows the message", () => {
    const range = { start: 90, end: 100 };
    expect(includeIndex(range, 100, 95, sizes)).toBe(range);
  });

  it("grows toward a message just outside, with a little room around it", () => {
    expect(includeIndex({ start: 90, end: 100 }, 100, 85, sizes)).toEqual({ start: 83, end: 100 });
    expect(includeIndex({ start: 10, end: 20 }, 100, 22, sizes)).toEqual({ start: 10, end: 25 });
  });

  it("moves to a message too far away to grow to, centred on it", () => {
    expect(includeIndex({ start: 90, end: 100 }, 100, 3, sizes)).toEqual({ start: 0, end: 10 });
    expect(includeIndex({ start: 900, end: 910 }, 1000, 500, sizes)).toEqual({
      start: 495,
      end: 505,
    });
    expect(includeIndex({ start: 0, end: 10 }, 1000, 998, sizes)).toEqual({
      start: 990,
      end: 1000,
    });
  });
});

describe("anchorOf and resolveAnchor", () => {
  it("finds the same window again in the same list", () => {
    const list = ids(100);
    const range = { start: 40, end: 60 };
    expect(resolveAnchor(list, anchorOf(list, range), sizes)).toEqual(range);
  });

  it("follows the newest when the window reached it, so arrivals are shown", () => {
    const list = ids(100);
    const anchor = anchorOf(list, { start: 90, end: 100 });
    expect(anchor.last).toBeNull();
    expect(resolveAnchor(ids(103), anchor, sizes)).toEqual({ start: 90, end: 103 });
  });

  it("stays on the same messages when one before them is deleted", () => {
    const list = ids(100);
    const anchor = anchorOf(list, { start: 40, end: 60 });
    const fewer = list.filter((id) => id !== "m5");
    expect(resolveAnchor(fewer, anchor, sizes)).toEqual({ start: 39, end: 59 });
  });

  it("holds its place when one of its edge messages is deleted", () => {
    const list = ids(100);
    const anchor = anchorOf(list, { start: 40, end: 60 });
    const withoutFirst = list.filter((id) => id !== "m40");
    expect(resolveAnchor(withoutFirst, anchor, sizes)).toEqual({ start: 40, end: 59 });
    const withoutLast = list.filter((id) => id !== "m59");
    expect(resolveAnchor(withoutLast, anchor, sizes)).toEqual({ start: 40, end: 60 });
  });

  it("does not stay on new messages after the newer ones on screen when it did not reach the newest", () => {
    const list = ids(100);
    const anchor = anchorOf(list, { start: 40, end: 60 });
    expect(resolveAnchor(ids(105), anchor, sizes)).toEqual({ start: 40, end: 60 });
  });

  it("copes with an emptied list and with an anchor taken on an empty one", () => {
    const anchor = anchorOf(ids(100), { start: 40, end: 60 });
    expect(resolveAnchor([], anchor, sizes)).toEqual({ start: 0, end: 0 });
    const empty = anchorOf([], { start: 0, end: 0 });
    expect(resolveAnchor(ids(30), empty, sizes)).toEqual({ start: 20, end: 30 });
  });

  it("shows the newest again when the messages it was on are all gone", () => {
    // The chat was cleared and three starred messages stayed.
    const anchor = anchorOf(ids(100), { start: 90, end: 100 });
    expect(resolveAnchor(["s1", "s2", "s3"], anchor, sizes)).toEqual({ start: 0, end: 3 });
  });

  it("never resolves to an empty window while there are messages", () => {
    const list = ids(10);
    const anchor = anchorOf(list, { start: 8, end: 9 });
    const range = resolveAnchor(ids(3), anchor, sizes);
    expect(range.end).toBeGreaterThan(range.start);
    expect(range.end).toBeLessThanOrEqual(3);
  });
});

describe("edgeToExtend", () => {
  const view = { scrollTop: 1000, scrollHeight: 5000, clientHeight: 500 };

  it("asks for older messages near the top, when there are any", () => {
    expect(edgeToExtend({ ...view, scrollTop: 200 }, { start: 10, end: 40 }, 40)).toBe("up");
    expect(edgeToExtend({ ...view, scrollTop: 200 }, { start: 0, end: 40 }, 40)).toBeNull();
  });

  it("asks for newer messages near the bottom, when the window stops short of the newest", () => {
    const nearBottom = { ...view, scrollTop: 4200 };
    expect(edgeToExtend(nearBottom, { start: 10, end: 40 }, 60)).toBe("down");
    expect(edgeToExtend(nearBottom, { start: 10, end: 40 }, 40)).toBeNull();
  });

  it("asks for nothing in the middle", () => {
    expect(edgeToExtend(view, { start: 10, end: 40 }, 60)).toBeNull();
  });

  it("fills a list shorter than the view from above", () => {
    const short = { scrollTop: 0, scrollHeight: 400, clientHeight: 500 };
    expect(edgeToExtend(short, { start: 10, end: 20 }, 20)).toBe("up");
  });
});

describe("firstVisible", () => {
  const bottoms = [100, 200, 300, 400];
  const bottomOf = (index: number) => bottoms[index];

  it("finds the first row whose bottom is below the top of the view", () => {
    expect(firstVisible(4, bottomOf, 0)).toBe(0);
    expect(firstVisible(4, bottomOf, 150)).toBe(1);
    expect(firstVisible(4, bottomOf, 200)).toBe(2);
    expect(firstVisible(4, bottomOf, 399)).toBe(3);
  });

  it("finds none when every row is above the view", () => {
    expect(firstVisible(4, bottomOf, 400)).toBe(-1);
    expect(firstVisible(0, bottomOf, 0)).toBe(-1);
  });
});

describe("scrollAfterChange", () => {
  it("moves the scroll by as much as the anchored row moved", () => {
    // Rows were added above: the anchored row went down by 1200.
    expect(scrollAfterChange(300, 40, 1240)).toBe(1500);
    // Rows were let go above: it went up by 800.
    expect(scrollAfterChange(2000, 40, -760)).toBe(1200);
    expect(scrollAfterChange(300, 40, 40)).toBe(300);
  });
});
