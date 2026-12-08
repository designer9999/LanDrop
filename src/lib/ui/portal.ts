/**
 * Attachment that moves an element to the end of <body> for as long as it is
 * mounted. A layer that covers the window (dialog, menu, snackbar, tooltip)
 * must not be positioned, clipped or made inert by the component it was
 * declared in; at the end of <body> it also stacks above the layers that
 * opened before it.
 *
 * Put it on a child of the block's root element, never on the root itself:
 * Svelte removes a block by walking from its first node to its last, and
 * would walk the wrong siblings if that first node had been moved.
 *
 *   <div hidden><div {@attach portal}>…</div></div>
 */
export function portal(node: HTMLElement): () => void {
  document.body.appendChild(node);
  return () => node.remove();
}
