/** The real outside world for the chat logic: the LAN service, this window, sound and notifications. */
import { getVoicePlayer } from "$lib/audio/player.svelte";
import { getVoiceRecorder } from "$lib/audio/recorder.svelte";
import type { ChatPorts } from "$lib/chat/ports";
import { saveVoiceNote } from "$lib/platform/files";
import { lanCancelTransfer, lanSendChatEvent, lanSendFiles, lanSendText } from "$lib/platform/lan";
import { sendNativeNotification } from "$lib/platform/notifications";
import { windowShow } from "$lib/platform/window";
import { playReceiveSound } from "$lib/utils/notification-sound";

/** The ports backed by the platform layer; the app supplies the two that are its own. */
export function platformChatPorts(host: Pick<ChatPorts, "notice" | "updateInProgress">): ChatPorts {
  return {
    sendText: lanSendText,
    sendFiles: lanSendFiles,
    sendChatEvent: lanSendChatEvent,
    cancelTransfer: lanCancelTransfer,
    windowFocused: () => document.hasFocus(),
    showWindow: windowShow,
    playSound: playReceiveSound,
    nativeNotification: sendNativeNotification,
    saveVoiceNote,
    audioBusy: () => getVoiceRecorder().active || getVoicePlayer().playing,
    now: () => performance.now(),
    notice: host.notice,
    updateInProgress: host.updateInProgress,
  };
}
