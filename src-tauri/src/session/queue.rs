//! The sender's queue for file batches: at most `MAX_BATCHES_PER_PEER` run to
//! one peer at once, and the rest wait their turn in the order they were sent.
//! Texts and chat events do not queue.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use crate::identity::normalize_uuid;

/// A receiver refuses a ninth concurrent transfer from one address with
/// "receiver is busy" (`MAX_TRANSFER_SESSIONS_PER_IP` in `admission.rs`).
/// Batches take at most half of that, so the texts and chat events sent
/// beside them, which do not queue, still find a slot.
pub(crate) const MAX_BATCHES_PER_PEER: usize = 4;

/// Batch slots per peer, keyed by canonical device id. A peer is tracked
/// only while a batch to it runs or waits.
#[derive(Default)]
pub(crate) struct SendQueue {
    peers: Mutex<HashMap<String, Arc<Semaphore>>>,
}

impl SendQueue {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Arc<Semaphore>>> {
        self.peers.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Wait for a free batch slot to `peer_id`. Batches are served in the
    /// order they asked. Cancel safe: dropping the future gives up its place
    /// and takes no slot.
    pub(crate) async fn acquire(&self, peer_id: &str) -> SendSlot<'_> {
        let key = normalize_uuid(peer_id).unwrap_or_else(|| peer_id.trim().to_string());
        let semaphore = self
            .lock()
            .entry(key.clone())
            .or_insert_with(|| Arc::new(Semaphore::new(MAX_BATCHES_PER_PEER)))
            .clone();
        let mut slot = SendSlot {
            permit: None,
            _claim: Claim {
                queue: self,
                key,
                semaphore: Some(semaphore.clone()),
            },
        };
        // The semaphore is never closed, so this waits and never fails.
        slot.permit = semaphore.acquire_owned().await.ok();
        slot
    }

    #[cfg(test)]
    fn tracked_peers(&self) -> usize {
        self.lock().len()
    }
}

/// A batch slot to one peer, held until the send ends.
pub(crate) struct SendSlot<'a> {
    // Declared first: the permit goes back before the claim is released.
    permit: Option<OwnedSemaphorePermit>,
    _claim: Claim<'a>,
}

/// A running or waiting batch's hold on its peer's entry. The last one to
/// let go removes the entry.
struct Claim<'a> {
    queue: &'a SendQueue,
    key: String,
    semaphore: Option<Arc<Semaphore>>,
}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        let mut peers = self.queue.lock();
        drop(self.semaphore.take());
        // Every other holder (a claim or a permit) keeps its own reference,
        // and new claims are only made under this lock: one reference left
        // is the map's own, so nobody runs or waits for this peer.
        if peers
            .get(&self.key)
            .is_some_and(|semaphore| Arc::strong_count(semaphore) == 1)
        {
            peers.remove(&self.key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{MAX_BATCHES_PER_PEER, SendQueue};
    use crate::error::AppError;
    use crate::session::outbound::with_cancel;
    use std::time::Duration;
    use tokio::time::timeout;
    use tokio_util::sync::CancellationToken;

    const PEER: &str = "550e8400-e29b-41d4-a716-446655440000";
    const OTHER: &str = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
    const WAIT: Duration = Duration::from_millis(50);

    #[tokio::test(flavor = "current_thread")]
    async fn at_most_four_batches_to_a_peer_run_and_the_rest_wait_in_order() {
        assert_eq!(MAX_BATCHES_PER_PEER, 4);
        let queue = SendQueue::default();
        let mut running = Vec::new();
        for _ in 0..MAX_BATCHES_PER_PEER {
            running.push(
                timeout(WAIT, queue.acquire(PEER))
                    .await
                    .expect("a free slot"),
            );
        }

        // The fifth and sixth wait, in the order they were sent.
        let fifth = queue.acquire(PEER);
        let sixth = queue.acquire(PEER);
        tokio::pin!(fifth, sixth);
        assert!(timeout(WAIT, &mut fifth).await.is_err(), "fifth must wait");
        assert!(timeout(WAIT, &mut sixth).await.is_err(), "sixth must wait");

        // Another peer does not wait for this one.
        let other = timeout(WAIT, queue.acquire(OTHER)).await;
        assert!(other.is_ok(), "peers have queues of their own");

        drop(running.pop());
        let fifth = timeout(WAIT, &mut fifth).await.expect("fifth goes first");
        assert!(
            timeout(WAIT, &mut sixth).await.is_err(),
            "sixth still waits"
        );
        drop(fifth);
        assert!(timeout(WAIT, &mut sixth).await.is_ok(), "then the sixth");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn one_device_is_one_queue_however_its_id_is_written() {
        let queue = SendQueue::default();
        let mut running = Vec::new();
        for _ in 0..MAX_BATCHES_PER_PEER {
            running.push(queue.acquire(&PEER.to_uppercase()).await);
        }
        assert!(
            timeout(WAIT, queue.acquire(&format!(" {PEER} ")))
                .await
                .is_err()
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_waiting_batch_can_be_cancelled_and_takes_no_slot_with_it() {
        let queue = SendQueue::default();
        let mut running = Vec::new();
        for _ in 0..MAX_BATCHES_PER_PEER {
            running.push(queue.acquire(PEER).await);
        }
        let cancel = CancellationToken::new();
        let waiting = with_cancel(Some(&cancel), async {
            queue.acquire(PEER).await;
            Ok(())
        });
        tokio::pin!(waiting);
        assert!(timeout(WAIT, &mut waiting).await.is_err(), "it waits");
        cancel.cancel();
        let error = waiting.await.unwrap_err();
        assert!(matches!(error, AppError::Cancelled), "{error:?}");

        // The slot freed next goes to the next batch, not to the cancelled one.
        drop(running.pop());
        assert!(timeout(WAIT, queue.acquire(PEER)).await.is_ok());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_peer_with_nothing_running_or_waiting_is_forgotten() {
        let queue = SendQueue::default();
        let first = queue.acquire(PEER).await;
        let second = queue.acquire(OTHER).await;
        assert_eq!(queue.tracked_peers(), 2);
        drop(first);
        assert_eq!(queue.tracked_peers(), 1);
        drop(second);
        assert_eq!(queue.tracked_peers(), 0);

        // A batch that gave up waiting leaves nothing behind either.
        let mut running = Vec::new();
        for _ in 0..MAX_BATCHES_PER_PEER {
            running.push(queue.acquire(PEER).await);
        }
        assert!(timeout(WAIT, queue.acquire(PEER)).await.is_err());
        running.clear();
        assert_eq!(queue.tracked_peers(), 0);
    }
}
