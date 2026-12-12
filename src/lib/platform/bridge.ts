/**
 * The one way into the backend. Every command rejects with
 * `{ code, message }` (src-tauri/src/error.rs, `AppError::code`);
 * invokeCommand turns that into a BridgeError, so a caller tells failures
 * apart by `code` and shows `message`, which reads as it always did.
 */
import { invoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";
import { errorText } from "$lib/utils/errors";

/**
 * The codes the backend rejects with. They are stable: a code is never
 * renamed or reused. `unknown` is everything that is not a backend error: a
 * plugin's plain-string refusal, an IPC failure.
 */
export type BridgeErrorCode =
  | "cancelled"
  | "peer_unreachable"
  | "security"
  | "delivery_unconfirmed"
  | "text_too_long"
  | "rejected"
  | "invalid_input"
  | "unsupported"
  | "timeout"
  | "protocol"
  | "connection"
  | "disk_full"
  | "storage"
  | "io"
  | "task"
  | "tauri"
  | "platform"
  | "internal"
  | "unknown";

export class BridgeError extends Error {
  override readonly name = "BridgeError";
  readonly code: BridgeErrorCode;

  constructor(code: BridgeErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

function isBackendError(value: unknown): value is { code: string; message: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { code?: unknown }).code === "string" &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

/** Whatever a command rejected with, as a BridgeError. */
export function toBridgeError(reason: unknown): BridgeError {
  if (reason instanceof BridgeError) return reason;
  if (isBackendError(reason)) {
    return new BridgeError(reason.code as BridgeErrorCode, reason.message);
  }
  if (reason instanceof Error) return new BridgeError("unknown", reason.message, { cause: reason });
  // Android plugins can reject with just { message }, without a Rust error code.
  return new BridgeError("unknown", errorText(reason));
}

/** The backend's code for a failure; `unknown` for anything that did not come from it. */
export function errorCode(error: unknown): BridgeErrorCode {
  return toBridgeError(error).code;
}

/** Call a backend command. Rejects with a BridgeError. */
export async function invokeCommand<T>(
  command: string,
  ...rest: [args?: InvokeArgs, options?: InvokeOptions]
): Promise<T> {
  try {
    return await invoke<T>(command, ...rest);
  } catch (error) {
    throw toBridgeError(error);
  }
}
