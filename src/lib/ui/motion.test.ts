import { describe, expect, it } from "vitest";
import { prefersReducedMotion, scrollBehaviorFor, smoothScroll } from "./motion";

describe("scripted scrolling", () => {
  it("animates unless less motion was asked for", () => {
    expect(scrollBehaviorFor(false)).toBe("smooth");
    expect(scrollBehaviorFor(true)).toBe("auto");
  });

  it("assumes no preference where there is no window to ask", () => {
    expect(prefersReducedMotion()).toBe(false);
    expect(smoothScroll()).toBe("smooth");
  });
});
