/**
 * What to tell the user about one of their messages that did not get a
 * delivery receipt. The backend says "Delivery was not confirmed" when the
 * peer may have received the message but its acknowledgement never came
 * back: that is not a failure, it is not knowing. Sending again is safe
 * either way, because the receiver merges a retry by its message ID.
 */

/** The backend's error when a message was sent but its receipt never arrived. */
export const DELIVERY_UNCONFIRMED = "Delivery was not confirmed";
/** The error a send that the user cancelled is stored with. */
export const SEND_CANCELLED = "Cancelled";

export interface SendFailure {
  kind: "cancelled" | "unconfirmed" | "failed";
  /** A few words, for the line under the bubble and the delivery mark. */
  label: string;
  /** The whole story, for a screen reader and a snackbar. */
  detail: string;
  /** What Retry does, when it needs saying. */
  retry?: string;
}

export function describeSendFailure(error: string | undefined): SendFailure {
  if (error === SEND_CANCELLED) {
    return { kind: "cancelled", label: "Cancelled", detail: "Sending was cancelled" };
  }
  if (error === DELIVERY_UNCONFIRMED) {
    return {
      kind: "unconfirmed",
      label: "May or may not have arrived",
      detail: "Delivery wasn't confirmed: the message may or may not have arrived",
      retry: "Send it again. If it did arrive, it won't show twice.",
    };
  }
  return {
    kind: "failed",
    label: "Not delivered",
    detail: `Not delivered: ${error ?? "unknown error"}`,
  };
}
