/**
 * A voice note is never left recording out of sight. When its conversation is
 * no longer on screen (another conversation, Settings) or the app is hidden
 * or paused (Android stops a backgrounded webview's capture), the recording
 * stops and waits as a draft attachment of the conversation it was started
 * in. It is never sent by itself.
 */
import type { VoiceNotes } from "$lib/chat/voice-notes";
import type { AppState } from "$lib/state/app-state.svelte";

/** Whether a recording for `peerId` can still be seen by the user. */
export function recordingInView(
  app: Pick<AppState, "activeView" | "activeDeviceId">,
  peerId: string | null,
  hidden: boolean,
): boolean {
  return !hidden && app.activeView === "transfer" && app.activeDeviceId === peerId;
}

export function useVoiceGuard(app: AppState, voice: VoiceNotes) {
  const recorder = voice.recorder;

  // Leaving the conversation, or recording while already out of sight.
  $effect(() => {
    if (!recorder.engaged || recorder.phase === "requesting") return;
    if (!recordingInView(app, recorder.peerId, document.visibilityState === "hidden")) {
      void voice.keep();
    }
  });

  // The window is hidden, minimised or the app paused. Not while the
  // microphone is still being asked for: Android's permission dialog may
  // hide the page, and a recording that starts out of sight is caught above.
  $effect(() => {
    const holding = () => recorder.engaged && recorder.phase !== "requesting";
    const leave = () => {
      if (holding() && document.visibilityState === "hidden") void voice.keep();
    };
    const gone = () => {
      if (holding()) void voice.keep();
    };
    document.addEventListener("visibilitychange", leave);
    window.addEventListener("pagehide", gone);
    return () => {
      document.removeEventListener("visibilitychange", leave);
      window.removeEventListener("pagehide", gone);
    };
  });
}
