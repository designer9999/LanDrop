/**
 * The message of anything that was thrown: an Error (a BridgeError from a
 * backend command among them), a backend `{ code, message }` that did not pass
 * through invokeCommand, or a plugin's plain string.
 */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(error ?? "Unknown error");
}
