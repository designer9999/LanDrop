import { describe, expect, it } from "vitest";
import { fakeRecorder } from "$lib/audio/testing";
import { AppState } from "$lib/state/app-state.svelte";
import { ChatController } from "./chat-controller";
import { deferred, fakePorts, laptop, phone } from "./testing";

function setup(options: { refuse?: string } = {}) {
  const app = new AppState();
  const { ports, world } = fakePorts();
  const { recorder, advance } = fakeRecorder(options);
  const controller = new ChatController(app, ports, { recorder, platform: "windows" });
  app.upsertDevice(laptop);
  app.upsertDevice(phone);
  app.setActiveDevice(laptop.id);
  return { app, ports, world, voice: controller.voice, recorder, advance, controller };
}

const PATH = "C:\\data\\voice\\voice-note-1.weba";

describe("recording and sending a voice note", () => {
  it("sends the recording to its conversation with its metadata", async () => {
    const { app, ports, voice, recorder, advance } = setup();
    await voice.start(laptop.id);
    expect(recorder.phase).toBe("recording");
    advance(2000);

    await voice.send();

    expect(ports.saveVoiceNote).toHaveBeenCalledExactlyOnceWith(
      expect.any(Blob),
      "audio/webm;codecs=opus",
    );
    const [message] = app.messages.all;
    expect(message).toMatchObject({
      peerId: laptop.id,
      direction: "sent",
      text: "",
      status: "delivered",
      sendPaths: [PATH],
    });
    expect(message.attachments).toEqual([
      {
        name: "voice-note-1.weba",
        path: PATH,
        size: expect.any(String),
        type: "audio",
        voice: { durationMs: 2000, waveform: expect.stringMatching(/^[A-Za-z0-9+/]{64}$/) },
      },
    ]);
    expect(ports.sendFiles).toHaveBeenCalledExactlyOnceWith(
      laptop.id,
      [PATH],
      expect.objectContaining({
        messageId: message.id,
        voice: message.attachments?.[0].voice,
      }),
      expect.any(Function),
    );
    expect(recorder.phase).toBe("idle");
  });

  it("answers the message the draft is replying to", async () => {
    const { app, voice, advance } = setup();
    app.draft.text = "";
    app.messages.receiveText({ peerId: laptop.id, text: "See you at 6?", id: "q1" });
    app.draft.setReplyTo("q1");
    await voice.start(laptop.id);
    advance(1500);
    await voice.send();
    expect(app.messages.all.at(-1)).toMatchObject({
      replyTo: "q1",
      replyPreview: "See you at 6?",
    });
    expect(app.draft.value.replyTo).toBeUndefined();
  });

  it("drops a recording shorter than half a second without a word", async () => {
    const { app, ports, voice, recorder, advance } = setup();
    await voice.start(laptop.id);
    advance(300);
    await voice.send();
    expect(ports.saveVoiceNote).not.toHaveBeenCalled();
    expect(ports.notice).not.toHaveBeenCalled();
    expect(app.messages.all).toEqual([]);
    expect(recorder.phase).toBe("idle");
  });

  it("keeps the recording in the draft when the device went offline meanwhile", async () => {
    const { app, ports, voice, advance } = setup();
    await voice.start(laptop.id);
    advance(1500);
    app.devices.markOffline(laptop.id);
    await voice.send();
    expect(app.messages.all).toEqual([]);
    expect(app.drafts.get(laptop.id).files).toEqual([
      expect.objectContaining({ path: PATH, voice: expect.objectContaining({ durationMs: 1500 }) }),
    ]);
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith(
      "Laptop is offline. Your voice message is in the draft.",
    );
  });

  it("stays ready to send again when the recording could not be saved", async () => {
    const { app, ports, voice, recorder, advance } = setup();
    ports.saveVoiceNote.mockRejectedValueOnce(new Error("disk full"));
    await voice.start(laptop.id);
    advance(1500);
    await voice.send();
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith(
      "Couldn't save the voice message: disk full",
    );
    expect(recorder.phase).toBe("ready");
    await voice.send();
    expect(app.messages.all).toHaveLength(1);
    expect(recorder.phase).toBe("idle");
  });

  it("keeps a voice note available to retry after a failed review", async () => {
    const { app, ports, voice, recorder, advance } = setup();
    ports.saveVoiceNote.mockRejectedValueOnce(new Error("disk full"));
    await voice.start(laptop.id);
    advance(1500);
    await voice.keep(true);
    expect(recorder.phase).toBe("ready");
    await voice.keep(true);
    expect(app.drafts.get(laptop.id).files[0].path).toBe(PATH);
    expect(ports.sendFiles).not.toHaveBeenCalled();
  });

  it("hands a recording on once, however often it is asked to", async () => {
    const { app, ports, voice, advance } = setup();
    const saving = deferred<string>();
    ports.saveVoiceNote.mockReturnValueOnce(saving.promise);
    await voice.start(laptop.id);
    advance(1500);
    const sending = voice.send();
    const keeping = voice.keep();
    voice.discard();
    saving.resolve(PATH);
    await Promise.all([sending, keeping]);
    expect(ports.saveVoiceNote).toHaveBeenCalledOnce();
    expect(app.messages.all).toHaveLength(1);
    expect(app.drafts.get(laptop.id).files).toEqual([]);
  });
});

describe("leaving a recording", () => {
  it("keeps it as a draft of the conversation it was started in", async () => {
    const { app, ports, voice, recorder, advance } = setup();
    await voice.start(laptop.id);
    advance(3000);
    app.setActiveDevice(phone.id);
    await voice.keep();
    expect(recorder.phase).toBe("idle");
    expect(app.drafts.get(laptop.id).files).toEqual([
      {
        path: PATH,
        info: { name: "voice-note-1.weba", size_bytes: expect.any(Number), type: ".weba" },
        voice: { durationMs: 3000, waveform: expect.any(String) },
      },
    ]);
    expect(app.drafts.get(phone.id).files).toEqual([]);
    expect(ports.sendFiles).not.toHaveBeenCalled();
  });

  it("sends a kept recording from the draft like any attachment, still a voice note", async () => {
    const { app, ports, voice, controller, advance } = setup();
    await voice.start(laptop.id);
    advance(2000);
    await voice.keep();
    await controller.sendDraft();
    expect(ports.sendFiles).toHaveBeenCalledWith(
      laptop.id,
      [PATH],
      expect.objectContaining({ voice: expect.objectContaining({ durationMs: 2000 }) }),
      expect.any(Function),
    );
    expect(app.messages.all[0].attachments?.[0]).toMatchObject({ type: "audio" });
  });

  it("has nothing to keep when nothing is recording", async () => {
    const { app, ports, voice } = setup();
    await voice.keep();
    expect(ports.saveVoiceNote).not.toHaveBeenCalled();
    expect(app.drafts.get(laptop.id).files).toEqual([]);
  });
});

describe("a microphone that cannot be used", () => {
  it("says how to allow it, once per attempt, and holds nothing", async () => {
    const { ports, voice, recorder } = setup({ refuse: "NotAllowedError" });
    await voice.start(laptop.id);
    expect(ports.notice).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("Privacy & security → Microphone"),
    );
    expect(recorder.phase).toBe("idle");
  });
});

describe("retrying and forwarding a voice note", () => {
  it("carries the voice metadata on a retry and a forward", async () => {
    const { app, ports, voice, controller, advance } = setup();
    ports.sendFiles.mockRejectedValueOnce(new Error("connection refused"));
    await voice.start(laptop.id);
    advance(2000);
    await voice.send();
    const [failed] = app.messages.all;
    expect(failed.status).toBe("failed");

    await controller.retry(failed.id);
    await controller.forward(failed.id, phone.id);
    for (const call of ports.sendFiles.mock.calls) {
      expect(call[2].voice).toEqual(failed.attachments?.[0].voice);
    }
    expect(ports.sendFiles).toHaveBeenCalledTimes(3);
  });
});
