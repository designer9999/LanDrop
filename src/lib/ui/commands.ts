import { IS_MACOS } from "$lib/platform/platform";

export const commands = {
  settings: { key: ",", label: "Settings" },
  devices: { key: "k", label: "Find a device" },
  search: { key: "f", label: "Search conversation or settings" },
  files: { key: "o", label: "Attach files" },
} as const;

type Command = keyof typeof commands;

export function shortcut(command: Command) {
  return (IS_MACOS ? "⌘" : "Ctrl+") + commands[command].key.toUpperCase();
}

export function matches(event: KeyboardEvent, command: Command) {
  return (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === commands[command].key
  );
}

export function blocked(event: KeyboardEvent) {
  return (
    event.isComposing || event.defaultPrevented || !!document.querySelector("[data-modal-layer]")
  );
}
