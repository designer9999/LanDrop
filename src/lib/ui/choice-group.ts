/** A single Tab stop for a group of mutually exclusive toggle buttons. */
export function choiceGroup(node: HTMLElement) {
  const choices = () => [...node.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
  function sync() {
    const buttons = choices();
    const selected =
      buttons.find((item) => item.getAttribute("aria-pressed") === "true") ?? buttons[0];
    for (const button of buttons) button.tabIndex = button === selected ? 0 : -1;
  }
  function move(event: KeyboardEvent) {
    const buttons = choices();
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const next = {
      ArrowRight: index + 1,
      ArrowDown: index + 1,
      ArrowLeft: index - 1,
      ArrowUp: index - 1,
      Home: 0,
      End: buttons.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = buttons[(next + buttons.length) % buttons.length];
    target.focus();
    target.click();
  }
  const observer = new MutationObserver(sync);
  observer.observe(node, { subtree: true, attributeFilter: ["aria-pressed"], childList: true });
  node.addEventListener("keydown", move);
  sync();
  return () => {
    observer.disconnect();
    node.removeEventListener("keydown", move);
  };
}
