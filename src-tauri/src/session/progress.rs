//! Transfer progress: the `lan_transfer_progress` events of one send or
//! receive, throttled, and ended by exactly one terminal event however the
//! transfer ends.

use std::time::{Duration, Instant};
use tauri::AppHandle;

use super::outbound::SendStatus;
use crate::error::AppError;
use crate::events::{
    self, LogLevel, ReceiveCounters, SendCounters, TransferPhase, TransferProgress,
};

const PROGRESS_EMIT_MIN_INTERVAL: Duration = Duration::from_millis(100);

/// Rate-limits `lan_transfer_progress` emissions to at most one per 100 ms or
/// per 1% of total bytes — whichever comes first. A 10 GB transfer otherwise
/// serializes 40k+ events into the WebView. Terminal events bypass this.
pub(crate) struct ProgressThrottle {
    last_emit: Option<Instant>,
    last_bytes: u64,
    min_bytes_delta: u64,
}

impl ProgressThrottle {
    pub(crate) fn new(total_bytes: u64) -> Self {
        Self {
            last_emit: None,
            last_bytes: 0,
            min_bytes_delta: (total_bytes / 100).max(1),
        }
    }

    pub(crate) fn should_emit(&mut self, transferred_bytes: u64) -> bool {
        let due_time = self
            .last_emit
            .is_none_or(|at| at.elapsed() >= PROGRESS_EMIT_MIN_INTERVAL);
        let due_bytes = transferred_bytes.saturating_sub(self.last_bytes) >= self.min_bytes_delta;
        if due_time || due_bytes {
            self.last_emit = Some(Instant::now());
            self.last_bytes = transferred_bytes;
            true
        } else {
            false
        }
    }
}

/// What a transfer reports, and where: the webview, or a recorder in tests.
pub(crate) trait TransferEvents: Send + Sync {
    fn transfer_progress(&self, progress: &TransferProgress<'_>);

    /// A line for the user-visible log (`lan_log`).
    fn log(&self, level: LogLevel, text: &str);

    /// The app behind the events. Android resolves its private receive
    /// directory through it.
    #[cfg(target_os = "android")]
    fn app(&self) -> Option<&AppHandle>;
}

impl TransferEvents for AppHandle {
    fn transfer_progress(&self, progress: &TransferProgress<'_>) {
        events::transfer_progress(self, progress);
    }

    fn log(&self, level: LogLevel, text: &str) {
        events::lan_log(self, level, text);
    }

    #[cfg(target_os = "android")]
    fn app(&self) -> Option<&AppHandle> {
        Some(self)
    }
}

/// Where `lan_transfer_progress` events go, tagged with the message and peer
/// they belong to so the UI can track several transfers at once.
#[derive(Clone, Copy, Default)]
pub(crate) struct ProgressSink<'a> {
    pub(crate) events: Option<&'a dyn TransferEvents>,
    pub(crate) message_id: Option<&'a str>,
    pub(crate) peer_id: Option<&'a str>,
}

impl ProgressSink<'_> {
    pub(crate) fn emit(&self, progress: TransferProgress<'_>) {
        let Some(events) = self.events else {
            return;
        };
        events.transfer_progress(&progress.for_unit(self.message_id, self.peer_id));
    }
}

/// Whole-unit send progress. `start` once the files are counted and the
/// connection is up; `finish` with the outcome. A send dropped before
/// `finish` (cancelled, or the app quitting) still ends with an `error`.
pub(crate) struct SendProgress<'a> {
    sink: ProgressSink<'a>,
    counters: SendCounters,
    throttle: ProgressThrottle,
    finished: bool,
}

impl<'a> SendProgress<'a> {
    pub(crate) fn new(sink: ProgressSink<'a>) -> Self {
        Self {
            sink,
            counters: SendCounters {
                total_bytes: 0,
                total_files: 0,
                sent_bytes: 0,
                sent_files: 0,
            },
            throttle: ProgressThrottle::new(0),
            finished: false,
        }
    }

    /// Where the events go.
    pub(crate) fn sink(&self) -> ProgressSink<'a> {
        self.sink
    }

    /// The batch header is about to go out: `start`, with the totals.
    pub(crate) fn start(&mut self, total_bytes: u64, total_files: usize) {
        self.counters.total_bytes = total_bytes;
        self.counters.total_files = total_files;
        self.throttle = ProgressThrottle::new(total_bytes);
        self.sink
            .emit(TransferProgress::send(TransferPhase::Start, self.counters));
    }

    /// `bytes` more of `current_file` were written: `transferring`, throttled,
    /// and always for the last byte of the batch.
    pub(crate) fn add_bytes(&mut self, bytes: u64, current_file: &str) -> Result<(), AppError> {
        self.counters.sent_bytes = self
            .counters
            .sent_bytes
            .checked_add(bytes)
            .ok_or_else(|| AppError::internal("Sent byte counter overflowed"))?;
        let sent_bytes = self.counters.sent_bytes;
        if self.sink.events.is_some()
            && (sent_bytes == self.counters.total_bytes || self.throttle.should_emit(sent_bytes))
        {
            self.sink.emit(
                TransferProgress::send(TransferPhase::Transferring, self.counters)
                    .current_file(Some(current_file)),
            );
        }
        Ok(())
    }

    pub(crate) fn finish_file(&mut self) {
        self.counters.sent_files += 1;
    }

    /// The send ended: `done` with its status, or `error` with the reason,
    /// wherever it had got to.
    pub(crate) fn finish(&mut self, outcome: &Result<SendStatus, AppError>) {
        self.finished = true;
        match outcome {
            Ok(status) => self
                .sink
                .emit(TransferProgress::send(TransferPhase::Done, self.counters).status(*status)),
            Err(error) => self
                .sink
                .emit(TransferProgress::send_failed(&error.to_string())),
        }
    }
}

impl Drop for SendProgress<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.sink.emit(TransferProgress::send_failed(
                &AppError::Cancelled.to_string(),
            ));
        }
    }
}

/// Whole-unit receive progress. The protocol announces each file's size only
/// when that file starts, so `total_bytes` is the sum of sizes announced so far
/// and grows as a batch proceeds; `total_files` is known from the batch header.
/// Intermediate events are throttled to ~10 Hz per unit, not per file. A
/// receive dropped after `start` and before `finish` (the app quitting) still
/// ends with an `error`.
pub(crate) struct ReceiveProgress<'a> {
    sink: ProgressSink<'a>,
    total_files: u32,
    received_files: u32,
    total_bytes: u64,
    received_bytes: u64,
    last_emit: Option<Instant>,
    /// Started and not finished yet.
    open: bool,
}

impl<'a> ReceiveProgress<'a> {
    pub(crate) fn new(sink: ProgressSink<'a>, total_files: u32) -> Self {
        Self {
            sink,
            total_files,
            received_files: 0,
            total_bytes: 0,
            received_bytes: 0,
            last_emit: None,
            open: false,
        }
    }

    /// Android resolves its private receive directory through the app handle.
    #[cfg(target_os = "android")]
    pub(crate) fn handle(&self) -> Option<&'a AppHandle> {
        self.sink.events.and_then(|events| events.app())
    }

    fn counters(&self) -> ReceiveCounters {
        ReceiveCounters {
            total_files: self.total_files,
            received_files: self.received_files,
            total_bytes: self.total_bytes,
            received_bytes: self.received_bytes,
        }
    }

    /// Emit unconditionally.
    fn emit(&mut self, phase: TransferPhase, current_file: Option<&str>) {
        if self.sink.events.is_none() {
            return;
        }
        self.sink
            .emit(TransferProgress::receive(phase, self.counters()).current_file(current_file));
        self.last_emit = Some(Instant::now());
    }

    /// The unit started: `start`.
    pub(crate) fn start(&mut self) {
        self.open = true;
        self.emit(TransferPhase::Start, None);
    }

    /// The unit ended: `done`, or `error` with the reason.
    pub(crate) fn finish(&mut self, outcome: Result<(), &AppError>) {
        self.open = false;
        match outcome {
            Ok(()) => self.emit(TransferPhase::Done, None),
            Err(error) => self.sink.emit(TransferProgress::receive_failed(
                self.counters(),
                &error.to_string(),
            )),
        }
    }

    fn due(&self) -> bool {
        self.sink.events.is_some()
            && self
                .last_emit
                .is_none_or(|at| at.elapsed() >= PROGRESS_EMIT_MIN_INTERVAL)
    }

    /// A file header arrived announcing `size` more bytes.
    pub(crate) fn begin_file(&mut self, size: u64) {
        self.total_bytes = self.total_bytes.saturating_add(size);
    }

    pub(crate) fn add_bytes(&mut self, bytes: u64, current_file: &str) {
        self.received_bytes = self.received_bytes.saturating_add(bytes);
        if self.due() {
            self.emit(TransferPhase::Transferring, Some(current_file));
        }
    }

    pub(crate) fn finish_file(&mut self, current_file: &str) {
        self.received_files = self.received_files.saturating_add(1);
        if self.due() {
            self.emit(TransferPhase::Transferring, Some(current_file));
        }
    }
}

impl Drop for ReceiveProgress<'_> {
    fn drop(&mut self) {
        if self.open {
            self.finish(Err(&AppError::Cancelled));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{ProgressSink, ReceiveProgress, SendProgress};
    use crate::error::AppError;
    use crate::session::outbound::SendStatus;
    use crate::test_support::RecordedProgress;

    #[test]
    fn progress_throttle_emits_on_time_or_percent_steps() {
        use super::ProgressThrottle;

        let mut throttle = ProgressThrottle::new(1_000_000);
        // First call has no previous emit: always due.
        assert!(throttle.should_emit(0));
        // A tiny step right after is neither 100 ms old nor 1% of the total.
        assert!(!throttle.should_emit(1));
        // Crossing 1% (10_000 bytes) emits regardless of elapsed time.
        assert!(throttle.should_emit(10_001));

        // A zero-byte total must not divide by zero and must stay emit-capable.
        let mut empty = ProgressThrottle::new(0);
        assert!(empty.should_emit(0));
    }

    #[test]
    fn a_send_ends_with_one_terminal_event_however_it_ends() {
        let recorded = RecordedProgress::default();
        let sink = ProgressSink {
            events: Some(&recorded),
            message_id: Some("m1"),
            peer_id: Some("peer"),
        };

        // Finished: `done` with the status and the final counters.
        let mut progress = SendProgress::new(sink);
        progress.start(10, 1);
        progress.add_bytes(10, "a.txt").unwrap();
        progress.finish_file();
        progress.finish(&Ok(SendStatus::Delivered));
        drop(progress);
        assert_eq!(
            recorded.phases(),
            ["start", "transferring", "done"],
            "{:?}",
            recorded.events()
        );
        let done = recorded.events().pop().unwrap();
        assert_eq!(done["status"], "delivered");
        assert_eq!(done["sent_files"], 1);
        assert_eq!(done["message_id"], "m1");

        // Failed before it started (no route): `error` alone, with the reason.
        let recorded = RecordedProgress::default();
        let mut progress = SendProgress::new(ProgressSink {
            events: Some(&recorded),
            ..sink
        });
        progress.finish(&Err(AppError::peer_unreachable("peer")));
        drop(progress);
        assert_eq!(recorded.phases(), ["error"]);

        // Dropped mid-send (cancelled, the app quitting): still one `error`.
        let recorded = RecordedProgress::default();
        let mut progress = SendProgress::new(ProgressSink {
            events: Some(&recorded),
            ..sink
        });
        progress.start(10, 1);
        drop(progress);
        assert_eq!(recorded.phases(), ["start", "error"]);
        assert_eq!(recorded.events()[1]["error"], "cancelled");
    }

    #[test]
    fn a_receive_that_started_ends_with_one_terminal_event_however_it_ends() {
        let recorded = RecordedProgress::default();
        let sink = ProgressSink {
            events: Some(&recorded),
            message_id: None,
            peer_id: Some("peer"),
        };
        let mut progress = ReceiveProgress::new(sink, 1);
        progress.start();
        progress.finish(Err(&AppError::timeout("File transfer stalled")));
        drop(progress);
        assert_eq!(recorded.phases(), ["start", "error"]);

        // Dropped mid-receive: the app is quitting.
        let recorded = RecordedProgress::default();
        let mut progress = ReceiveProgress::new(
            ProgressSink {
                events: Some(&recorded),
                ..sink
            },
            1,
        );
        progress.start();
        progress.begin_file(4);
        drop(progress);
        assert_eq!(recorded.phases(), ["start", "error"]);

        // Never started: nothing to end.
        let recorded = RecordedProgress::default();
        drop(ReceiveProgress::new(
            ProgressSink {
                events: Some(&recorded),
                ..sink
            },
            1,
        ));
        assert!(recorded.phases().is_empty());
    }
}
