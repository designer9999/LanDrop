/** The debug log shown in Settings: the most recent backend and app events of this session. */
import { logTime } from "./clock";
import type { LogEntry } from "./model";

const MAX_LOG_ENTRIES = 500;

export class LogsState {
  entries = $state.raw<readonly LogEntry[]>([]);

  add(level: LogEntry["level"], text: string) {
    const next = [...this.entries, { level, text, time: logTime() }];
    this.entries = next.length > MAX_LOG_ENTRIES ? next.slice(-MAX_LOG_ENTRIES) : next;
  }

  clear() {
    const previous = this.entries;
    this.entries = [];
    return () => {
      this.entries = [...previous, ...this.entries].slice(-MAX_LOG_ENTRIES);
    };
  }
}
