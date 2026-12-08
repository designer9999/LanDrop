/**
 * The demo's world: a handful of devices and their conversations, built
 * relative to a given moment so that "Today" and "Yesterday" always read
 * right. One conversation (the Pixel) holds every kind of message and every
 * state the app can draw. Pure data: nothing here touches the app.
 */
import { encodeWaveform, levelFromRms, reduceLevels } from "$lib/audio/waveform";
import type { DiscoveredPeer, FileInfo, TransferProgress } from "$lib/platform/types";
import type {
  DiscoveredDevice,
  MessageAttachment,
  MessageEntry,
  PersistedAppState,
} from "$lib/state/model";
import { DEFAULT_HOTKEYS, PERSISTED_STATE_VERSION } from "$lib/state/model";
import { DEMO_AUDIO, DEMO_CLIP, DEMO_PICTURES } from "./assets";

export const PEERS = {
  pixel: "7f3a9c1e-51d2-4c8b-9a41-0d5e7b2c1a01",
  studio: "2b8d4e6f-93a1-4f0c-b7d2-6c1e9a3f5b02",
  anna: "c4e1a7b9-0d3f-4a6e-8b52-1f7d9c3e5a03",
  mira: "9a5c3e1b-7f2d-4b8a-a6c4-3e1d5f7b9c04",
  thinkpad: "e6b2d8f4-1a3c-4e5d-9f70-5b3a1c7e9d05",
  nas: "1d7f5b3a-9c2e-4d6f-b1a8-7e5c3a1f9b06",
  tablet: "5e9c1a3f-7b4d-4a2c-8e6b-9d1f3b5a7c07",
} as const;
export type PeerKey = keyof typeof PEERS;

/** Message IDs a scene needs to address. */
export const MESSAGES = {
  code: "demo-code",
  photo: "demo-photo",
  grid: "demo-grid",
  video: "demo-video",
  file: "demo-file",
  folder: "demo-folder",
  failed: "demo-failed",
  sending: "demo-sending",
  receiving: "demo-receiving",
  question: "demo-question",
  firstUnread: "demo-unread-1",
  voiceIn: "demo-voice-in",
  voiceOut: "demo-voice-out",
  audioFile: "demo-audio-file",
} as const;

const DOWNLOADS = "C:\\Users\\Sam\\Downloads\\LanDrop";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const LONG_TEXT =
  "Quick recap of this morning so it's written down somewhere: the router in the studio was " +
  "handing out addresses from two pools, which is why the laptop kept dropping off the list. " +
  "I moved everything onto one subnet and reserved addresses for the NAS and the printer. " +
  "Transfers between the desk and the phone now hold a steady 90 MB/s, and discovery finds " +
  "every device in under two seconds. If anything disappears again, tell me which one and " +
  "roughly when — the log keeps a day of history.";

const CODE_TEXT =
  "Here's the helper I mentioned:\n```ts\nexport function fileSizeStr(bytes: number): string {\n" +
  "  if (bytes < 1024) return `${bytes} B`;\n" +
  '  const units = ["KB", "MB", "GB"];\n' +
  "  let value = bytes / 1024;\n" +
  "  let unit = 0;\n" +
  "  while (value >= 1024 && unit < units.length - 1) {\n" +
  "    value /= 1024;\n    unit += 1;\n  }\n" +
  "  return `${value.toFixed(1)} ${units[unit]}`;\n}\n```\nDrop it next to the other utils.";

function image(path: string, size: string): MessageAttachment {
  return { name: path.split("\\").pop() ?? path, path, size, type: "image" };
}

function file(name: string, size: string, folder = DOWNLOADS): MessageAttachment {
  return { name, path: `${folder}\\${name}`, size, type: "file" };
}

/** A voice note of the demo, with the waveform its recorder would have drawn. */
export function voiceNote(clip: keyof typeof DEMO_AUDIO, size: string): MessageAttachment {
  const { path, levels } = DEMO_AUDIO[clip];
  return {
    name: path.split("\\").pop() ?? path,
    path,
    size,
    type: "audio",
    voice: {
      durationMs: levels.length * 100,
      waveform: encodeWaveform(reduceLevels(levels.map(levelFromRms))),
    },
  };
}

export interface DemoWorld {
  /** What the store plugin hands back at startup. */
  saved: PersistedAppState;
  /** What the history database holds at startup, oldest first. */
  messages: MessageEntry[];
  /** Devices that discovery announces, the first of which becomes the open conversation. */
  online: DiscoveredPeer[];
  /** The message that is still being sent, and how far it has got. */
  sending: { id: string; steps: TransferProgress[] };
  /** A batch that is arriving, as its progress events. */
  receiving: TransferProgress[];
  /** Text left unsent in a conversation. */
  drafts: Partial<Record<PeerKey, string>>;
  receiveFolder: string;
  peerFolders: Record<string, string>;
}

/** Everything the demo starts from, with "now" as the newest moment in it. */
export function buildDemoWorld(now: Date = new Date()): DemoWorld {
  const at = (msAgo: number) => new Date(now.getTime() - msAgo).toISOString();
  const [sunset, lake, pines, dunes, night, coast] = DEMO_PICTURES;
  const P = PEERS.pixel;

  const devices: Array<
    Pick<DiscoveredDevice, "id" | "alias" | "deviceType" | "color" | "avatarIcon">
  > = [
    {
      id: PEERS.pixel,
      alias: "Pixel 9",
      deviceType: "mobile",
      color: 0,
      avatarIcon: "phone_android",
    },
    { id: PEERS.studio, alias: "Studio PC", deviceType: "desktop", color: 3 },
    { id: PEERS.anna, alias: "Anna's MacBook", deviceType: "desktop", color: 4 },
    { id: PEERS.mira, alias: "Mira's iPhone", deviceType: "mobile", color: 1 },
    { id: PEERS.thinkpad, alias: "ThinkPad (1.8)", deviceType: "desktop", color: 6 },
    { id: PEERS.nas, alias: "Office NAS", deviceType: "desktop", color: 7, avatarIcon: "home" },
    { id: PEERS.tablet, alias: "Galaxy Tab", deviceType: "mobile", color: 5 },
  ];

  const sent = (
    id: string,
    msAgo: number,
    text: string,
    extra: Partial<MessageEntry> = {},
  ): MessageEntry => ({
    id,
    peerId: P,
    direction: "sent",
    text,
    timestamp: at(msAgo),
    status: "delivered",
    ...extra,
  });
  const received = (
    id: string,
    msAgo: number,
    text: string,
    extra: Partial<MessageEntry> = {},
  ): MessageEntry => ({
    id,
    peerId: P,
    direction: "received",
    text,
    timestamp: at(msAgo),
    ...extra,
  });

  const pixel: MessageEntry[] = [
    // Two days ago: text in every form.
    received("p1", 2 * DAY + 190 * MINUTE, "Hey! Are you at your desk?"),
    sent("p2", 2 * DAY + 189 * MINUTE, "Yep, just sat down ☕"),
    received("p3", 2 * DAY + 187 * MINUTE, LONG_TEXT),
    sent(
      "p4",
      2 * DAY + 180 * MINUTE,
      "Nice. The notes are at https://github.com/designer9999/LanDrop/wiki/Network-setup and the status page is www.example.org/status (bookmark it).",
    ),
    received(
      "p5",
      2 * DAY + 178 * MINUTE,
      "Run `pnpm tokens` after you edit `tokens.ts`, then `pnpm check`.",
    ),
    sent(MESSAGES.code, 2 * DAY + 170 * MINUTE, CODE_TEXT, { starred: true }),

    // Yesterday: media, replies, edits, reactions, a tombstone, a failed receive.
    received(MESSAGES.photo, DAY + 300 * MINUTE, "", { attachments: [image(sunset, "3.4 MB")] }),
    sent("p8", DAY + 298 * MINUTE, "😍"),
    received("p9", DAY + 296 * MINUTE, "That helper works on my side too", {
      replyTo: MESSAGES.code,
      replyPreview: "Here's the helper I mentioned:",
    }),
    sent("p10", DAY + 290 * MINUTE, "Great — shipping it tonight, after the review", {
      editedAt: at(DAY + 288 * MINUTE),
      reactions: { theirs: "🔥" },
    }),
    received("p11", DAY + 280 * MINUTE, "", { deleted: true }),
    received(
      MESSAGES.grid,
      DAY + 200 * MINUTE,
      "From the weekend — pick the ones you want printed",
      {
        attachments: [
          image(lake, "2.8 MB"),
          image(pines, "4.1 MB"),
          image(dunes, "3.0 MB"),
          image(night, "2.2 MB"),
          image(coast, "3.7 MB"),
          image(sunset, "3.4 MB"),
        ],
        reactions: { mine: "❤️", theirs: "👍" },
      },
    ),
    received("p13", DAY + 150 * MINUTE, "", {
      attachments: [file("invoice-2026-11.pdf", "184.2 KB")],
      status: "failed",
      error: "1 of 3 files arrived before the connection dropped",
    }),

    // Today: video, files, a folder, and every delivery state.
    sent(MESSAGES.video, 95 * MINUTE, "", {
      attachments: [
        { name: "harbour-timelapse.mp4", path: DEMO_CLIP, size: "48.6 MB", type: "video" },
      ],
    }),
    // An audio file sent as a file: no voice metadata, a plain track.
    received(MESSAGES.audioFile, 88 * MINUTE, "", {
      attachments: [
        { name: "harbour-ambience.mp3", path: DEMO_AUDIO.file.path, size: "1.1 MB", type: "audio" },
      ],
    }),
    received(MESSAGES.file, 80 * MINUTE, "Final numbers attached", {
      attachments: [file("Q4-report.pdf", "2.4 MB")],
    }),
    sent(MESSAGES.folder, 62 * MINUTE, "", {
      attachments: [
        {
          name: "brand-assets",
          path: "C:\\Users\\Sam\\Projects\\brand-assets",
          size: "312.5 MB",
          type: "folder",
          fileCount: 48,
        },
        file("release-notes.md", "6.1 KB", "C:\\Users\\Sam\\Projects"),
        file("tokens.ts", "38.4 KB", "C:\\Users\\Sam\\Projects"),
      ],
    }),
    // Voice notes both ways, and a reply that quotes one.
    received(MESSAGES.voiceIn, 46 * MINUTE, "", {
      attachments: [voiceNote("received", "184.2 KB")],
    }),
    sent("p-voice-reply", 45 * MINUTE, "Sounds good — I'll bring the drive", {
      replyTo: MESSAGES.voiceIn,
      replyPreview: "Voice message (0:23)",
    }),
    sent(MESSAGES.voiceOut, 43 * MINUTE, "", {
      attachments: [voiceNote("sent", "64.0 KB")],
      sendPaths: [DEMO_AUDIO.sent.path],
      reactions: { theirs: "👍" },
    }),
    received(MESSAGES.question, 40 * MINUTE, "See you at 6?", { reactions: { mine: "👍" } }),
    // Sent, but the receipt never came back.
    sent("p18", 38 * MINUTE, "On my way", {
      status: "failed",
      error: "Delivery was not confirmed",
    }),
    sent(MESSAGES.failed, 20 * MINUTE, "Can you resend the invoice? Only one page came through.", {
      status: "failed",
      error: "Pixel 9 did not answer",
    }),
    sent(MESSAGES.sending, 6 * MINUTE, "", {
      attachments: [file("raw-footage.zip", "1.2 GB", "D:\\Footage")],
      sendPaths: ["D:\\Footage\\raw-footage.zip"],
    }),
    received(MESSAGES.firstUnread, 4 * MINUTE, "Sending it again now"),
    received("p22", 3 * MINUTE, "Also — the photos from Saturday are coming over 📷"),
  ];

  const other = (
    peerId: string,
    id: string,
    direction: MessageEntry["direction"],
    msAgo: number,
    text: string,
    extra: Partial<MessageEntry> = {},
  ): MessageEntry => ({
    id,
    peerId,
    direction,
    text,
    timestamp: at(msAgo),
    ...(direction === "sent" ? { status: "delivered" as const } : {}),
    ...extra,
  });

  const others: MessageEntry[] = [
    other(PEERS.studio, "s1", "received", DAY + 500 * MINUTE, "Render finished, 42 minutes"),
    other(PEERS.studio, "s2", "sent", DAY + 420 * MINUTE, "", {
      attachments: [image(night, "2.2 MB")],
    }),

    other(PEERS.anna, "a1", "sent", 3 * DAY, "Slides are almost done"),
    other(
      PEERS.anna,
      "a2",
      "received",
      50 * MINUTE,
      "Morning! Did the rehearsal recording upload?",
    ),
    other(PEERS.anna, "a3", "received", 48 * MINUTE, "I only see the first half on the share"),
    other(PEERS.anna, "a4", "received", 12 * MINUTE, "Can you send the deck before 5?"),
    other(PEERS.thinkpad, "t1", "received", 5 * DAY, "", {
      attachments: [file("drivers.zip", "88.0 MB")],
    }),
    other(PEERS.nas, "n1", "sent", 8 * DAY, "", {
      attachments: [file("backup-2026-11-30.tar", "14.2 GB", "D:\\Backups")],
    }),
    other(PEERS.tablet, "g1", "received", 21 * DAY, "Reading list for the flight ✈️"),
    other(PEERS.tablet, "g2", "received", 150 * MINUTE, "", {
      attachments: [voiceNote("tablet", "96.0 KB")],
    }),
  ];

  const messages = [...pixel, ...others].sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const saved: PersistedAppState = {
    version: PERSISTED_STATE_VERSION,
    devices: devices.map((device) => ({ ...device, ip: "", online: false })),
    activeDeviceId: null,
    lastReadAt: {
      // Everything is read except the two newest from the Pixel and Anna's three.
      [PEERS.pixel]: at(5 * MINUTE),
      [PEERS.studio]: at(0),
      [PEERS.anna]: at(DAY),
      [PEERS.thinkpad]: at(0),
      [PEERS.nas]: at(0),
      [PEERS.tablet]: at(0),
    },
    notificationsEnabled: true,
    popOnReceive: false,
    receiveOptions: {},
    hotkeys: { ...DEFAULT_HOTKEYS, enabled: true },
  };

  const peer = (
    key: PeerKey,
    ip: string,
    routes: Pick<DiscoveredPeer, "network" | "lan_ip" | "tailscale_ip">,
    caps: string[] = ["ack", "chat2"],
  ): DiscoveredPeer => {
    const device = devices.find((entry) => entry.id === PEERS[key])!;
    return {
      id: device.id,
      alias: device.alias,
      device_type: device.deviceType,
      ip,
      port: 29171,
      caps,
      ...routes,
    };
  };

  const total = 1_288_490_189;
  const sendStep = (bytes: number): TransferProgress => ({
    direction: "send",
    phase: "transferring",
    message_id: MESSAGES.sending,
    peer_id: P,
    total_bytes: total,
    total_files: 1,
    sent_bytes: bytes,
    sent_files: 0,
    current_file: "raw-footage.zip",
  });
  const receiveStep = (phase: TransferProgress["phase"], bytes: number, files: number) =>
    ({
      direction: "receive",
      phase,
      message_id: MESSAGES.receiving,
      peer_id: P,
      total_bytes: 86_400_000,
      total_files: 12,
      received_bytes: bytes,
      received_files: files,
      current_file: "IMG_2041.jpg",
    }) satisfies TransferProgress;

  return {
    saved,
    messages,
    online: [
      peer("pixel", "192.168.1.42", { network: "lan", lan_ip: "192.168.1.42" }),
      peer("studio", "192.168.1.10", {
        network: "lan",
        lan_ip: "192.168.1.10",
        tailscale_ip: "100.84.12.7",
      }),
      peer("anna", "100.101.33.4", { network: "tailscale", tailscale_ip: "100.101.33.4" }),
      peer("mira", "192.168.1.57", { network: "lan", lan_ip: "192.168.1.57" }),
      peer("thinkpad", "192.168.1.88", { network: "lan", lan_ip: "192.168.1.88" }, []),
    ],
    sending: {
      id: MESSAGES.sending,
      // Two samples a moment apart give the bubble a transfer rate to show.
      steps: [sendStep(441_000_000), sendStep(489_600_000)],
    },
    receiving: [receiveStep("start", 0, 0), receiveStep("transferring", 31_700_000, 4)],
    drafts: { studio: "I'll bring the drive over after lunch, unless you" },
    receiveFolder: DOWNLOADS,
    peerFolders: { [PEERS.pixel]: "C:\\Users\\Sam\\Pictures\\From Pixel" },
  };
}

/** What `get_file_info` says about a path in the demo. */
export function demoFileInfo(path: string): FileInfo {
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { name, size_bytes: 327_680_000, type: "folder", count: 48 };
  // A size that differs from file to file but is the same every time.
  const size_bytes = 40_000 + ((name.length * 7919) % 97) * 61_000;
  return { name, size_bytes, type: `.${name.slice(dot + 1).toLowerCase()}` };
}
