/** Checking a typed global shortcut before the system is asked to register it. */

const SHORTCUT_MODIFIERS = new Set([
  "SHIFT",
  "CTRL",
  "CONTROL",
  "ALT",
  "OPTION",
  "SUPER",
  "CMD",
  "COMMAND",
  "CMDORCTRL",
  "CMDORCONTROL",
  "COMMANDORCTRL",
  "COMMANDORCONTROL",
]);

/** Key names the global-shortcut backend can register. */
const SHORTCUT_KEY = new RegExp(
  "^(?:" +
    [
      "[A-Z0-9]",
      "KEY[A-Z]",
      "DIGIT[0-9]",
      "F(?:[1-9]|1[0-9]|2[0-4])",
      "NUM(?:PAD)?(?:[0-9]|ADD|PLUS|DECIMAL|DIVIDE|ENTER|EQUAL|MULTIPLY|SUBTRACT)",
      "ARROW(?:DOWN|LEFT|RIGHT|UP)|DOWN|LEFT|RIGHT|UP",
      "BACKQUOTE|BACKSLASH|BRACKETLEFT|BRACKETRIGHT|COMMA|EQUAL|MINUS|PERIOD|QUOTE",
      "SEMICOLON|SLASH|BACKSPACE|CAPSLOCK|ENTER|SPACE|TAB|DELETE|END|HOME|INSERT",
      "PAGEDOWN|PAGEUP|PRINTSCREEN|SCROLLLOCK|NUMLOCK|PAUSE|PAUSEBREAK|ESCAPE|ESC",
      "(?:AUDIO)?VOLUME(?:DOWN|UP|MUTE)",
      "MEDIA(?:PLAY|PAUSE|PLAYPAUSE|STOP|TRACKNEXT|TRACKPREV|TRACKPREVIOUS)",
      "[`\\\\\\[\\],=\\-.';/]",
    ].join("|") +
    ")$",
);

/** Keys that may be a shortcut on their own: no app needs them for typing or editing. */
const STANDALONE_SHORTCUT_KEY =
  /^(?:F(?:[1-9]|1[0-9]|2[0-4])|PAUSE|PAUSEBREAK|PRINTSCREEN|SCROLLLOCK|INSERT|(?:AUDIO)?VOLUME\w+|MEDIA\w+)$/;

export type ShortcutCheck = { ok: true; shortcut: string } | { ok: false; reason: string };

/**
 * Check a typed global shortcut ("F3", "Ctrl+Shift+L") and return it in the
 * stored form: upper case, no spaces. The system has the final say when the
 * shortcut is registered; this catches what would fail there, and plain typing
 * keys, which a system-wide shortcut would take away from every other app.
 */
export function parseShortcut(input: string): ShortcutCheck {
  const text = input.replace(/\s+/g, "").toUpperCase();
  if (!text) return { ok: false, reason: "Type a shortcut, for example F3 or Ctrl+Shift+L." };
  const tokens = text.split("+");
  if (tokens.some((token) => !token)) {
    return { ok: false, reason: "Join the keys with +, for example Ctrl+Shift+L." };
  }
  const key = tokens[tokens.length - 1];
  const modifiers = tokens.slice(0, -1);
  if (SHORTCUT_MODIFIERS.has(key)) {
    return { ok: false, reason: "Add a key after the modifiers, for example Ctrl+Shift+L." };
  }
  const stray = modifiers.find((token) => !SHORTCUT_MODIFIERS.has(token));
  if (stray) {
    return {
      ok: false,
      reason: `Use one key, with Ctrl, Alt, Shift or Win/Cmd before it ("${stray}" is not one of those).`,
    };
  }
  if (!SHORTCUT_KEY.test(key)) return { ok: false, reason: `"${key}" is not a key name.` };
  const strong = modifiers.some((token) => token !== "SHIFT");
  if (!strong && !STANDALONE_SHORTCUT_KEY.test(key)) {
    return {
      ok: false,
      reason: `Add Ctrl, Alt or Win/Cmd: ${key} alone would stop working in every other app.`,
    };
  }
  return { ok: true, shortcut: tokens.join("+") };
}
