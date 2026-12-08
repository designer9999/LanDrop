/**
 * Motion that script starts. Stylesheets follow `prefers-reduced-motion`
 * through the tokens; a scroll started from script has to ask.
 */

/** How a scripted scroll should move: at once for someone who asked for less motion. */
export function scrollBehaviorFor(reducedMotion: boolean): ScrollBehavior {
  return reducedMotion ? "auto" : "smooth";
}

/** Whether the person has asked the system for less motion. False where that cannot be asked. */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** The `behavior` for `scrollTo`, `scrollBy` and `scrollIntoView` when the scroll should animate. */
export function smoothScroll(): ScrollBehavior {
  return scrollBehaviorFor(prefersReducedMotion());
}
