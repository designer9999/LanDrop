/**
 * What the demo shows, read from the page's URL. Pure, so the parameter
 * handling can be tested without a page.
 *
 *   ?demo                      the Pixel conversation: every message kind and state
 *   &screen=<name>             chat (default) | empty | pick | welcome | nodevices |
 *                              offline | error | settings
 *   &peer=<key>                pixel | studio | anna | mira | thinkpad | nas | tablet
 *   &open=<name>[,<name>…]     something opened on top, in order; see OPENABLE
 *   &at=<where>                top | bottom | a message key from seed.ts (code, grid, …)
 *   &theme=dark|light          default: the system's preference
 *   &seed=<hex>                seed colour, without the #
 *   &variant=<id>              scheme variant, for example tonalSpot
 *   &mica=<0–100>              translucent window backdrop at that opacity
 *   &legacy                    the shared transfer bar of a LanDrop 1.8 peer
 *   &update=<phase>            available | none: what Settings → About finds
 *   &scene=large               ten thousand older messages with the Pixel (large.ts)
 *   &frame=<size>              show the demo in a frame of that window size:
 *                              compact (520×720), min (420×550), wide (1100×760) or <w>x<h>
 */
import { VARIANT_INFO, type SchemeVariant } from "$lib/theme/m3-color";
import { MESSAGES, PEERS, type PeerKey } from "./seed";

export const SCREENS = [
  "chat",
  "empty",
  "pick",
  "welcome",
  "nodevices",
  "offline",
  "error",
  "settings",
] as const;
export type Screen = (typeof SCREENS)[number];

/** Things a scene can open on top of its screen. */
export const OPENABLE = [
  "drawer",
  "device",
  "more",
  "attach",
  "menu",
  "react",
  "viewer",
  "video",
  "preview",
  "search",
  "starred",
  "reply",
  "edit",
  "files",
  "clear",
  "delete",
  "forget",
  "drop",
  "snackbar",
  "jump",
  "theme",
  "about",
  "log",
  // Voice notes: one playing, recording (needs a microphone; a fake one in
  // Chrome with --use-fake-device-for-media-stream), and one left in the draft.
  "play",
  "record",
  "voicedraft",
] as const;
export type Openable = (typeof OPENABLE)[number];

export const FRAMES: Readonly<Record<string, { width: number; height: number }>> = {
  compact: { width: 520, height: 720 },
  min: { width: 420, height: 550 },
  wide: { width: 1100, height: 760 },
};

export interface Scene {
  screen: Screen;
  peer: PeerKey | null;
  open: Openable[];
  at: string | null;
  theme: "dark" | "light" | null;
  seed: string | null;
  variant: SchemeVariant | null;
  mica: number | null;
  legacy: boolean;
  update: "available" | "none" | null;
  frame: { width: number; height: number } | null;
}

function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | null {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

function parseFrame(value: string | null): Scene["frame"] {
  if (!value) return null;
  if (value in FRAMES) return FRAMES[value];
  const size = /^(\d{3,4})x(\d{3,4})$/.exec(value);
  return size ? { width: Number(size[1]), height: Number(size[2]) } : null;
}

export function parseScene(search: string): Scene {
  const params = new URLSearchParams(search);
  const seed = params.get("seed");
  const mica = params.get("mica");
  const at = params.get("at");
  return {
    screen: oneOf(params.get("screen"), SCREENS) ?? "chat",
    peer: oneOf(params.get("peer"), Object.keys(PEERS) as PeerKey[]),
    open: (params.get("open") ?? "")
      .split(",")
      .map((name) => oneOf(name.trim(), OPENABLE))
      .filter((name): name is Openable => name !== null),
    at: at === "top" || at === "bottom" || (at !== null && at in MESSAGES) ? at : null,
    theme: oneOf(params.get("theme"), ["dark", "light"] as const),
    seed: seed && /^[0-9a-fA-F]{6}$/.test(seed) ? `#${seed}` : null,
    variant: oneOf(
      params.get("variant"),
      VARIANT_INFO.map((info) => info.id),
    ),
    mica: mica !== null && /^\d{1,3}$/.test(mica) ? Math.min(100, Number(mica)) : null,
    legacy: params.has("legacy"),
    update: oneOf(params.get("update"), ["available", "none"] as const),
    frame: parseFrame(params.get("frame")),
  };
}

/** The same URL without its frame, for the page shown inside the frame. */
export function unframed(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("frame");
  return `?${params.toString().replace(/=(?=&|$)/g, "")}`;
}
