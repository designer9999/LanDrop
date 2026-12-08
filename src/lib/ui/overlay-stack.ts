/**
 * The modal layers that are open, in the order they opened. The last one is
 * the only one a person can reach: everything else in <body> is made inert,
 * except floating layers (menus, snackbars, tooltips), which may belong to
 * the layer on top.
 */

/** Marks a body-level element that stays usable above a modal layer. */
export const FLOATING_LAYER_ATTRIBUTE = "data-floating-layer";

/**
 * Which of `children` must be inert while `top` is the topmost modal layer.
 * Pure, so the rule can be tested without a document.
 */
export function inertChildren<T>(
  children: readonly T[],
  top: T | undefined,
  isFloating: (child: T) => boolean,
): Set<T> {
  if (top === undefined) return new Set();
  return new Set(children.filter((child) => child !== top && !isFloating(child)));
}

const layers: HTMLElement[] = [];
/** Elements this module made inert, so it only ever undoes its own work. */
const inerted = new Set<HTMLElement>();

function sync(): void {
  const children = [...document.body.children].filter(
    (child): child is HTMLElement => child instanceof HTMLElement,
  );
  const blocked = inertChildren(children, layers.at(-1), (child) =>
    child.hasAttribute(FLOATING_LAYER_ATTRIBUTE),
  );
  for (const child of children) {
    if (blocked.has(child)) {
      if (!child.inert) {
        child.inert = true;
        inerted.add(child);
      }
    } else if (inerted.has(child)) {
      child.inert = false;
      inerted.delete(child);
    }
  }
}

/** Register an open modal layer (a child of <body>). Returns the function that removes it. */
export function pushLayer(node: HTMLElement): () => void {
  layers.push(node);
  sync();
  return () => {
    const index = layers.indexOf(node);
    if (index !== -1) layers.splice(index, 1);
    // The node is leaving the document; it must not stay in the set.
    inerted.delete(node);
    sync();
  };
}

export function isTopLayer(node: HTMLElement): boolean {
  return layers.at(-1) === node;
}
