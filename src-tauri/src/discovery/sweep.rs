//! The bounded concurrent probe sweep.

use std::future::Future;
use tokio::task::JoinSet;

/// Probes running at once in a /24 sweep and in a pass of the route monitor.
/// A probe of a dead address takes 700 ms, so a full /24 takes about 11 s.
pub(super) const SWEEP_WIDTH: usize = 16;

/// Probes every candidate, at most `width` at a time, and hands the results
/// back as they finish. Dropping the sweep aborts the probes still running.
pub(super) struct Sweep<C, P, T> {
    candidates: C,
    probe: P,
    width: usize,
    running: JoinSet<T>,
}

impl<C, P, F, T> Sweep<C, P, T>
where
    C: Iterator,
    P: FnMut(C::Item) -> F,
    F: Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    pub(super) fn new(candidates: impl IntoIterator<IntoIter = C>, width: usize, probe: P) -> Self {
        Self {
            candidates: candidates.into_iter(),
            probe,
            width,
            running: JoinSet::new(),
        }
    }

    /// The next probe to finish, or `None` once every candidate was probed.
    /// A probe is started for each free slot first, so the caller decides
    /// between two results whether the sweep goes on. A probe that panicked
    /// has no result and is skipped. Cancel safe: no result is lost when the
    /// returned future is dropped.
    pub(super) async fn next(&mut self) -> Option<T> {
        loop {
            while self.running.len() < self.width {
                let Some(candidate) = self.candidates.next() else {
                    break;
                };
                self.running.spawn((self.probe)(candidate));
            }
            if let Ok(outcome) = self.running.join_next().await? {
                return Some(outcome);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Sweep;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    #[tokio::test(flavor = "current_thread", start_paused = true)]
    async fn every_candidate_is_probed_and_never_more_than_the_width_at_once() {
        let running = Arc::new(AtomicUsize::new(0));
        let widest = Arc::new(AtomicUsize::new(0));
        let mut sweep = Sweep::new(0..50_u64, 4, |candidate| {
            let running = running.clone();
            let widest = widest.clone();
            async move {
                let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                widest.fetch_max(now, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(700)).await;
                running.fetch_sub(1, Ordering::SeqCst);
                candidate
            }
        });
        let mut probed = Vec::new();
        while let Some(candidate) = sweep.next().await {
            probed.push(candidate);
        }
        probed.sort_unstable();
        assert_eq!(probed, (0..50).collect::<Vec<_>>());
        assert_eq!(widest.load(Ordering::SeqCst), 4);
    }

    #[tokio::test(flavor = "current_thread", start_paused = true)]
    async fn results_arrive_as_probes_finish_and_a_free_slot_is_refilled_at_once() {
        // The first candidate is slow; the others overtake it two at a time.
        let started = Arc::new(AtomicUsize::new(0));
        let mut sweep = Sweep::new([900_u64, 100, 200, 300], 2, |millis| {
            let started = started.clone();
            async move {
                started.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(millis)).await;
                millis
            }
        });
        assert_eq!(sweep.next().await, Some(100));
        // Only the width has been started; the slot that just became free is
        // filled when the caller asks for the next result.
        assert_eq!(started.load(Ordering::SeqCst), 2);
        assert_eq!(sweep.next().await, Some(200));
        assert_eq!(sweep.next().await, Some(300));
        assert_eq!(sweep.next().await, Some(900));
        assert_eq!(sweep.next().await, None);
        assert_eq!(sweep.next().await, None, "an exhausted sweep stays so");
        assert_eq!(started.load(Ordering::SeqCst), 4);
    }

    #[tokio::test(flavor = "current_thread", start_paused = true)]
    async fn dropping_a_sweep_aborts_what_is_still_running_and_starts_nothing_more() {
        let started = Arc::new(AtomicUsize::new(0));
        let finished = Arc::new(AtomicUsize::new(0));
        let mut sweep = Sweep::new(0..10_u64, 3, |candidate| {
            let started = started.clone();
            let finished = finished.clone();
            async move {
                started.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(100 * (candidate + 1))).await;
                finished.fetch_add(1, Ordering::SeqCst);
                candidate
            }
        });
        // Found what the caller was looking for: stop here.
        assert_eq!(sweep.next().await, Some(0));
        drop(sweep);
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert_eq!(started.load(Ordering::SeqCst), 3);
        assert_eq!(finished.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_probe_that_panics_is_skipped() {
        let mut sweep = Sweep::new(0..4_u32, 2, |candidate| async move {
            assert_ne!(candidate, 1, "this probe fails");
            candidate
        });
        let mut probed = Vec::new();
        while let Some(candidate) = sweep.next().await {
            probed.push(candidate);
        }
        probed.sort_unstable();
        assert_eq!(probed, [0, 2, 3]);
    }

    #[tokio::test(flavor = "current_thread", start_paused = true)]
    async fn a_dropped_wait_loses_no_result() {
        let mut sweep = Sweep::new([50_u64, 500], 2, |millis| async move {
            tokio::time::sleep(Duration::from_millis(millis)).await;
            millis
        });
        // The caller's other branch wins the race, as `select!` on a cancel
        // token would: both probes keep running.
        let short = Duration::from_millis(10);
        assert!(tokio::time::timeout(short, sweep.next()).await.is_err());
        assert_eq!(sweep.next().await, Some(50));
        assert_eq!(sweep.next().await, Some(500));
        assert_eq!(sweep.next().await, None);
    }
}
