import { describe, expect, it } from "vitest";
import type { MessageEntry } from "$lib/state/model";
import {
  attachmentType,
  attachmentsFromReceived,
  attachmentsFromSelection,
  voiceOf,
} from "./attachments";

const voice = { durationMs: 4200, waveform: "gIA=" };

describe("attachmentType", () => {
  it("types only what the backend serves as media", () => {
    expect(attachmentType("a.PNG")).toBe("image");
    expect(attachmentType("a.mkv")).toBe("video");
    expect(attachmentType("logo.svg")).toBe("file");
    expect(attachmentType("clip.avi")).toBe("file");
  });

  it("types audio as audio, whatever recorded it", () => {
    expect(attachmentType("voice-note-1.m4a")).toBe("audio");
    expect(attachmentType("song.MP3")).toBe("audio");
    expect(attachmentType("clip.webm")).toBe("video");
  });
});

describe("voice notes as attachments", () => {
  it("keeps a draft's voice metadata on the message it becomes", () => {
    const [attachment] = attachmentsFromSelection([
      {
        path: "C:\\data\\voice\\voice-note-1.m4a",
        info: { name: "voice-note-1.m4a", size_bytes: 2048, type: ".m4a" },
        voice,
      },
    ]);
    expect(attachment).toEqual({
      name: "voice-note-1.m4a",
      path: "C:\\data\\voice\\voice-note-1.m4a",
      size: "2.0 KB",
      type: "audio",
      voice,
    });
  });

  it("marks a received voice note, and only a single audio file", () => {
    const note = { name: "voice-note-1.m4a", path: "C:\\data\\voice\\v.m4a", size: 2048 };
    expect(attachmentsFromReceived([note], 1, voice)).toEqual([
      { name: note.name, path: note.path, size: "2.0 KB", type: "audio", voice },
    ]);
    // Without metadata (an older peer, a plain file): audio with no voice.
    expect(attachmentsFromReceived([note], 1)[0]).not.toHaveProperty("voice");
    const two = attachmentsFromReceived([note, { ...note, name: "b.m4a" }], 2, voice);
    expect(two.every((attachment) => attachment.voice === undefined)).toBe(true);
  });

  it("finds the voice metadata a send carries", () => {
    const message = (attachments: MessageEntry["attachments"]): MessageEntry => ({
      id: "m1",
      peerId: "p",
      direction: "sent",
      text: "",
      timestamp: "",
      attachments,
      sendPaths: attachments?.map((a) => a.path),
    });
    const audio = { name: "v.m4a", path: "C:\\v.m4a", type: "audio" as const, voice };
    expect(voiceOf(message([audio]))).toEqual(voice);
    expect(voiceOf(message([{ ...audio, voice: undefined }]))).toBeUndefined();
    expect(voiceOf(message([audio, { ...audio, path: "C:\\w.m4a" }]))).toBeUndefined();
    expect(voiceOf(message([{ ...audio, type: "file" }]))).toBeUndefined();
  });
});
