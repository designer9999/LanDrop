/**
 * Voice notes in a conversation: recording one, sending it, keeping it as a
 * draft when the user leaves, throwing it away. The recorder holds the
 * recording; this decides where it goes. A recording is never sent without
 * the user's say-so and never left recording out of sight.
 */
import type { VoiceRecorder, VoiceRecording } from "$lib/audio/recorder.svelte";
import { microphoneHelp, type PlatformName } from "$lib/audio/voice";
import type { AppState } from "$lib/state/app-state.svelte";
import type { SelectedFile } from "$lib/state/model";
import { errorText } from "$lib/utils/errors";
import { fileExtension, fileNameFromPath } from "$lib/utils/file-utils";
import type { Outbox } from "./outbox";
import type { ChatPorts } from "./ports";

export class VoiceNotes {
  readonly recorder: VoiceRecorder;
  readonly #app: AppState;
  readonly #ports: ChatPorts;
  readonly #outbox: Outbox;
  readonly #platform: PlatformName;
  /** A send or keep under way: the recording has one destination. */
  #handing: Promise<void> | null = null;

  constructor(
    app: AppState,
    ports: ChatPorts,
    outbox: Outbox,
    recorder: VoiceRecorder,
    platform: PlatformName,
  ) {
    this.#app = app;
    this.#ports = ports;
    this.#outbox = outbox;
    this.recorder = recorder;
    this.#platform = platform;
  }

  /** Start recording in a conversation. A microphone that cannot be used says why. */
  async start(peerId: string): Promise<void> {
    const recorder = this.recorder;
    if (recorder.engaged || this.#handing) return;
    await recorder.start(peerId);
    if (recorder.phase === "error") {
      this.#ports.notice(microphoneHelp(recorder.problem ?? "failed", this.#platform));
      recorder.take();
    }
  }

  /** Stop and send the recording to the conversation it was made in. */
  send(): Promise<void> {
    return this.#hand(async (recording, file) => {
      this.recorder.take();
      await this.#outbox.sendVoiceNote(recording.peerId, file);
    }, true);
  }

  /**
   * Stop and keep the recording as a draft attachment of the conversation it
   * was made in: the user left it, or the app went out of sight.
   */
  keep(retryable = false): Promise<void> {
    return this.#hand(async (recording, file) => {
      this.recorder.take();
      this.#app.drafts.addFile(recording.peerId, file.path, file.info, file.voice);
    }, retryable);
  }

  /** Stop and throw the recording away. */
  discard(): void {
    if (!this.#handing) this.recorder.discard();
  }

  /**
   * Stop, save and pass the recording on. A recording too short to keep
   * ends here. When it cannot be saved: a send or review leaves it in the
   * bar to try again. A background save has nowhere to show the recording.
   */
  #hand(
    destination: (recording: VoiceRecording, file: SelectedFile) => Promise<void>,
    retryable: boolean,
  ): Promise<void> {
    if (this.#handing) return this.#handing;
    if (!this.recorder.engaged) return Promise.resolve();
    const handing = (async () => {
      const recording = await this.recorder.stop();
      if (!recording) return;
      const file = await this.#save(recording);
      if (file) {
        await destination(recording, file);
      } else if (!retryable) {
        this.recorder.take();
      }
    })();
    this.#handing = handing;
    void handing.finally(() => {
      if (this.#handing === handing) this.#handing = null;
    });
    return handing;
  }

  async #save(recording: VoiceRecording): Promise<SelectedFile | null> {
    try {
      const path = await this.#ports.saveVoiceNote(recording.blob, recording.mimeType);
      return {
        path,
        info: {
          name: fileNameFromPath(path, "voice-note"),
          size_bytes: recording.blob.size,
          type: (fileExtension(path) || ".") as `.${string}`,
        },
        voice: { durationMs: recording.durationMs, waveform: recording.waveform },
      };
    } catch (error) {
      this.#ports.notice(`Couldn't save the voice message: ${errorText(error)}`);
      return null;
    }
  }
}
