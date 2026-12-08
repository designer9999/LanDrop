/**
 * The one path for short in-app messages. Anything may call notify(); the app
 * shell shows the latest message in its snackbar.
 */

export class SnackbarState {
  message = $state("");
  visible = $state(false);
  /** Counts messages, so a repeated text still restarts the snackbar's timer. */
  seq = $state(0);

  show(message: string) {
    this.message = message;
    this.seq += 1;
    this.visible = true;
  }
}

let instance: SnackbarState | null = null;

export function getSnackbar(): SnackbarState {
  if (!instance) instance = new SnackbarState();
  return instance;
}

/** Show a short message at the bottom of the window. */
export function notify(message: string): void {
  getSnackbar().show(message);
}
