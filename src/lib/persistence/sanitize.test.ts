import { describe, expect, it } from "vitest";
import {
  devicesForPersistence,
  isStorable,
  normalizeHydratedDevices,
  sanitizeAttachment,
  sanitizeAttachments,
  sanitizeMessage,
  sanitizeMessages,
  storedMessage,
} from "./sanitize";
import type { DiscoveredDevice, MessageEntry } from "$lib/state/model";

describe("sanitizeAttachment", () => {
  it("keeps a well-formed attachment and drops unknown fields", () => {
    const result = sanitizeAttachment({
      name: "a.png",
      path: "/dl/a.png",
      size: "1.0 KB",
      type: "image",
      bogus: 1,
    });
    expect(result).toEqual({ name: "a.png", path: "/dl/a.png", size: "1.0 KB", type: "image" });
  });

  it("derives a missing name from the path", () => {
    expect(sanitizeAttachment({ path: "C:\\dl\\photo.png" })?.name).toBe("photo.png");
  });

  it("falls back to the file type for an unknown type", () => {
    expect(sanitizeAttachment({ name: "a", path: "/a", type: "wat" })?.type).toBe("file");
  });

  it("promotes an attachment with children to a folder and counts them", () => {
    const result = sanitizeAttachment({
      name: "docs",
      path: "/dl/docs",
      type: "file",
      children: [
        { name: "a.txt", path: "/dl/docs/a.txt", type: "file" },
        { name: "b.txt", path: "/dl/docs/b.txt", type: "file" },
      ],
    });
    expect(result?.type).toBe("folder");
    expect(result?.children).toHaveLength(2);
    expect(result?.fileCount).toBe(2);
  });

  it("caps nesting at one level", () => {
    const result = sanitizeAttachment({
      name: "top",
      path: "/dl/top",
      children: [
        {
          name: "sub",
          path: "/dl/top/sub",
          children: [{ name: "deep.txt", path: "/dl/top/sub/deep.txt" }],
        },
      ],
    });
    expect(result?.children?.[0].children).toBeUndefined();
  });

  it("shows media the backend no longer serves as a plain file", () => {
    // LanDrop 2.0 typed .svg and .avi as media; the backend refuses both.
    expect(
      sanitizeAttachment({ name: "logo.svg", path: "/dl/logo.svg", type: "image" })?.type,
    ).toBe("file");
    expect(
      sanitizeAttachment({ name: "clip.avi", path: "/dl/clip.avi", type: "video" })?.type,
    ).toBe("file");
  });

  it("keeps media whose name or path carries a served extension", () => {
    expect(sanitizeAttachment({ name: "IMG_1", path: "/dl/IMG_1.jpg", type: "image" })?.type).toBe(
      "image",
    );
    expect(
      sanitizeAttachment({ name: "clip.mp4", path: "content://media/7", type: "video" })?.type,
    ).toBe("video");
  });

  it("keeps a voice note's audio type and metadata", () => {
    const note = {
      name: "voice-note-1.m4a",
      path: "C:\\data\\voice\\voice-note-1.m4a",
      size: "21.0 KB",
      type: "audio",
      voice: { durationMs: 4200, waveform: "gIA=" },
    };
    expect(sanitizeAttachment(note)).toEqual(note);
    // An audio file without metadata (an older peer, a plain file) stays audio.
    const { voice: _voice, ...plain } = note;
    expect(sanitizeAttachment(plain)).toEqual(plain);
  });

  it("repairs or drops voice metadata it cannot trust", () => {
    const note = { name: "v.weba", path: "/data/voice/v.weba", type: "audio" };
    expect(
      sanitizeAttachment({ ...note, voice: { durationMs: 9e12, waveform: "<script>" } })?.voice,
    ).toEqual({ durationMs: 3_600_000, waveform: "" });
    expect(sanitizeAttachment({ ...note, voice: { durationMs: "long" } })).toEqual(note);
    // Voice metadata belongs to audio only; audio needs an audio extension.
    expect(
      sanitizeAttachment({
        name: "a.pdf",
        path: "/dl/a.pdf",
        type: "audio",
        voice: { durationMs: 10, waveform: "" },
      }),
    ).toEqual({ name: "a.pdf", path: "/dl/a.pdf", type: "file" });
  });

  it("leaves an older build's audio file typed as a file", () => {
    const old = { name: "song.mp3", path: "/dl/song.mp3", size: "3.1 MB", type: "file" };
    expect(sanitizeAttachment(old)).toEqual(old);
  });

  it("rejects non-records and fully empty entries", () => {
    expect(sanitizeAttachment(null)).toBeNull();
    expect(sanitizeAttachment("nope")).toBeNull();
    expect(sanitizeAttachment({ name: "", path: "" })).toBeNull();
  });
});

describe("sanitizeAttachments", () => {
  it("wraps a single record and drops invalid entries", () => {
    expect(sanitizeAttachments({ name: "a", path: "/a" })).toHaveLength(1);
    expect(sanitizeAttachments([{ name: "a", path: "/a" }, null, 3])).toHaveLength(1);
  });

  it("returns undefined rather than an empty array", () => {
    expect(sanitizeAttachments([])).toBeUndefined();
    expect(sanitizeAttachments("nope")).toBeUndefined();
  });
});

describe("sanitizeMessage", () => {
  it("round-trips a valid message unchanged", () => {
    const message = {
      id: "m1",
      peerId: "p1",
      direction: "sent",
      text: "hello",
      timestamp: "2026-01-01T00:00:00.000Z",
      starred: true,
    };
    expect(sanitizeMessage(message)).toEqual(message);
  });

  it("requires a peer id and a known direction", () => {
    expect(sanitizeMessage({ direction: "sent" })).toBeNull();
    expect(sanitizeMessage({ peerId: "p1", direction: "sideways" })).toBeNull();
    expect(sanitizeMessage(null)).toBeNull();
  });

  it("fills in a generated id and timestamp", () => {
    const result = sanitizeMessage({ peerId: "p1", direction: "received" });
    expect(result?.id).toBeTruthy();
    expect(Number.isNaN(Date.parse(result?.timestamp ?? ""))).toBe(false);
    expect(result?.text).toBe("");
  });

  it("fills in an empty id and timestamp as well: the history database needs both", () => {
    const result = sanitizeMessage({ id: "", peerId: "p1", direction: "sent", timestamp: "" });
    expect(result?.id).toBeTruthy();
    expect(result?.timestamp).toBeTruthy();
  });

  it("only keeps starred when it is exactly true", () => {
    expect(
      sanitizeMessage({ peerId: "p1", direction: "sent", starred: "yes" })?.starred,
    ).toBeUndefined();
  });
});

describe("sanitizeMessage (LanDrop 2 fields)", () => {
  const base = { id: "m1", peerId: "p", direction: "sent", text: "hi", timestamp: "t" };

  it("keeps reply, edit, reaction and retry metadata", () => {
    expect(
      sanitizeMessage({
        ...base,
        status: "delivered",
        replyTo: "m0",
        editedAt: "t2",
        reactions: { mine: "👍", theirs: 5 },
        sendPaths: ["/a", 3, ""],
      }),
    ).toEqual({
      ...base,
      status: "delivered",
      replyTo: "m0",
      editedAt: "t2",
      reactions: { mine: "👍" },
      sendPaths: ["/a"],
    });
  });

  it("turns in-flight states into a retryable failure after a restart", () => {
    expect(sanitizeMessage({ ...base, status: "sending" })).toMatchObject({
      status: "failed",
      error: "Interrupted when LanDrop closed",
    });
    expect(sanitizeMessage({ ...base, status: "bogus" })?.status).toBeUndefined();
  });

  it("strips all content from tombstones", () => {
    expect(
      sanitizeMessage({
        ...base,
        deleted: true,
        attachments: [{ name: "a", path: "/a", type: "file" }],
        reactions: { mine: "👍" },
      }),
    ).toEqual({ ...base, text: "", deleted: true });
  });
});

describe("sanitizeMessages", () => {
  it("filters invalid entries and returns an array for non-arrays", () => {
    expect(sanitizeMessages([{ peerId: "p1", direction: "sent" }, {}, null])).toHaveLength(1);
    expect(sanitizeMessages("nope")).toEqual([]);
  });
});

describe("normalizeHydratedDevices", () => {
  it("normalizes stored devices and forces them offline", () => {
    const devices = normalizeHydratedDevices(
      [
        {
          id: "p1",
          alias: "Laptop",
          deviceType: "desktop",
          ip: "192.168.1.5",
          color: 3,
          online: true,
        },
      ],
      [],
    );
    expect(devices).toHaveLength(1);
    expect(devices[0].online).toBe(false);
    expect(devices[0].alias).toBe("Laptop");
    expect(devices[0].color).toBe(3);
  });

  it("never restores a persisted receive folder (Rust owns it)", () => {
    const devices = normalizeHydratedDevices([{ id: "p1", outFolder: "C:\\stale" }], []);
    expect(devices[0].outFolder).toBeUndefined();
  });

  it("accepts the snake_case device_type from older snapshots", () => {
    const devices = normalizeHydratedDevices([{ id: "p1", device_type: "mobile" }], []);
    expect(devices[0].deviceType).toBe("mobile");
  });

  it("drops entries without an id and non-records", () => {
    expect(normalizeHydratedDevices([{ alias: "no id" }, null, 5], [])).toEqual([]);
    expect(normalizeHydratedDevices("nope", [])).toEqual([]);
  });

  it("creates placeholders for peers that only exist in history", () => {
    const messages = [
      { id: "m1", peerId: "ghostpeer-1234", direction: "received", text: "", timestamp: "t" },
    ] as MessageEntry[];
    const devices = normalizeHydratedDevices([], messages);
    expect(devices).toHaveLength(1);
    expect(devices[0].id).toBe("ghostpeer-1234");
    expect(devices[0].alias).toBe("Device-ghostpee");
    expect(devices[0].online).toBe(false);
  });

  it("does not duplicate a peer that is already known", () => {
    const messages = [
      { id: "m1", peerId: "p1", direction: "sent", text: "", timestamp: "t" },
    ] as MessageEntry[];
    expect(normalizeHydratedDevices([{ id: "p1" }], messages)).toHaveLength(1);
  });
});

describe("devicesForPersistence", () => {
  it("clears runtime-only and backend-owned fields", () => {
    const devices = [
      {
        id: "p1",
        alias: "A",
        deviceType: "desktop",
        ip: "1.2.3.4",
        online: true,
        color: 0,
        outFolder: "C:\\x",
        network: "tailscale",
        tailscaleIp: "100.64.0.2",
      },
    ] as DiscoveredDevice[];
    const persisted = devicesForPersistence(devices);
    expect(persisted[0].online).toBe(false);
    expect(persisted[0].outFolder).toBeUndefined();
    expect(persisted[0].ip).toBe("");
    expect(persisted[0].network).toBeUndefined();
    expect(persisted[0].tailscaleIp).toBeUndefined();
    expect(persisted[0].alias).toBe("A");
  });
});

describe("what the history database stores", () => {
  const message: MessageEntry = {
    id: "m1",
    peerId: "laptop",
    direction: "sent",
    text: "hi",
    timestamp: "2026-12-08T10:00:00.000Z",
  };

  it("stores a send or receive still in flight as failed, so a restart shows Retry", () => {
    expect(storedMessage({ ...message, status: "sending" })).toEqual({
      ...message,
      status: "failed",
      error: "Interrupted when LanDrop closed",
    });
    expect(storedMessage({ ...message, direction: "received", status: "receiving" })?.status).toBe(
      "failed",
    );
    expect(storedMessage({ ...message, status: "delivered" })).toEqual({
      ...message,
      status: "delivered",
    });
  });

  it("holds only whole characters: the backend's JSON parser refuses half of one", () => {
    // Half an emoji, as a cut at 200 characters or a broken source leaves it.
    const half = "😀".slice(0, 1);
    const stored = storedMessage({
      ...message,
      text: `broken ${half} text`,
      replyTo: "q1",
      replyPreview: `${"a".repeat(199)}😀`,
      reactions: { mine: `${"x".repeat(15)}😀`, theirs: half },
      attachments: [{ name: `clip${half}.png`, path: "C:\\pics\\clip.png", type: "image" }],
    });
    expect(JSON.stringify(stored)).not.toMatch(/\\ud[89a-f]/i);
    expect(stored?.text).toBe("broken \uFFFD text");
    expect(stored?.replyPreview).toBe("a".repeat(199));
    expect(stored?.reactions).toEqual({ mine: "x".repeat(15), theirs: "\uFFFD" });
    expect(stored?.attachments?.[0].name).toBe("clip\uFFFD.png");
  });

  it("is within the bounds the database checks", () => {
    expect(isStorable(message)).toBe(true);
    expect(isStorable({ ...message, id: "x".repeat(256) })).toBe(true);
    expect(isStorable({ ...message, id: "x".repeat(257) })).toBe(false);
    // Bytes, not characters: 86 three-byte characters are 258 bytes.
    expect(isStorable({ ...message, peerId: "€".repeat(86) })).toBe(false);
    expect(isStorable({ ...message, timestamp: "" })).toBe(false);
    expect(isStorable({ ...message, timestamp: "t".repeat(65) })).toBe(false);
    expect(isStorable({ ...message, text: "x".repeat(8 * 1024 * 1024) })).toBe(false);
    expect(isStorable({ ...message, text: "x".repeat(1024 * 1024) })).toBe(true);
  });
});
