/**
 * The one path for short in-app messages. Anything may call notify(); the app
 * shell shows the latest message in its snackbar.
 */

/** The one thing a message offers to do about itself. */
export interface SnackbarAction {
  label: string;
  run: () => void;
}

export class SnackbarState {
  message = $state("");
  visible = $state(false);
  /** Counts messages, so a repeated text still restarts the snackbar's timer. */
  seq = $state(0);
  /** What the message offers to do; a message with an action stays until it is used or dismissed. */
  action = $state.raw<SnackbarAction | null>(null);

  show(message: string, action: SnackbarAction | null = null) {
    this.message = message;
    this.action = action;
    this.seq += 1;
    this.visible = true;
  }
}

let instance: SnackbarState | null = null;

export function getSnackbar(): SnackbarState {
  if (!instance) instance = new SnackbarState();
  return instance;
}

/** Show a short message at the bottom of the window, with an action when it offers one. */
export function notify(message: string, action?: SnackbarAction): void {
  getSnackbar().show(message, action ?? null);
}
