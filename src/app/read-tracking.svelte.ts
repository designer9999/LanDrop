/** Reading the open conversation clears its unread badge — while the window actually has focus. */
import type { AppState } from "$lib/state/app-state.svelte";

function markOpenConversationRead(app: AppState) {
  const id = app.activeDeviceId;
  if (id && app.activeView === "transfer" && document.hasFocus()) app.markRead(id);
}

/** Keep the open conversation marked read for the life of the calling component. */
export function useReadTracking(app: AppState): void {
  $effect(() => {
    // Re-run for every change of the history: a message may have arrived here.
    void app.messages.all;
    markOpenConversationRead(app);
  });
  $effect(() => {
    const onFocus = () => markOpenConversationRead(app);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  });
}
