/** The message of anything that was thrown: backend commands reject with plain strings. */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? "Unknown error");
}
