/**
 * What to tell the user about one of their messages that did not get a
 * delivery receipt. The backend rejects with code `delivery_unconfirmed` when
 * the peer may have received the message but its acknowledgement never came
 * back: that is not a failure, it is not knowing. Sending again is safe
 * either way, because the receiver merges a retry by its message ID.
 *
 * A failed message keeps its reason as text (`MessageEntry.error`), in history
 * too, so the two failures that read differently are stored as fixed texts.
 */
import { errorCode } from "$lib/platform/bridge";
import { errorText } from "$lib/utils/errors";

/** The error a message is stored with when it was sent but its receipt never arrived. */
export const DELIVERY_UNCONFIRMED = "Delivery was not confirmed";
/** The error a send that the user cancelled is stored with. */
export const SEND_CANCELLED = "Cancelled";

/** The text a failed send is stored with, from what the send rejected with. */
export function sendFailureText(error: unknown): string {
  switch (errorCode(error)) {
    case "cancelled":
      return SEND_CANCELLED;
    case "delivery_unconfirmed":
      return DELIVERY_UNCONFIRMED;
    default:
      return errorText(error);
  }
}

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
