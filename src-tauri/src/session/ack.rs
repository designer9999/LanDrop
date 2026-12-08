//! Acknowledgements: what a receiver answers for a unit that carried an id,
//! and how a sender reads that answer. Both sides of one policy.

use std::time::Duration;
use tokio::time;

use super::outbound::SendStatus;
use crate::error::AppError;
use crate::wire::conn::Connection;
use crate::wire::frame::{MAX_ACK_ERROR_BYTES, Message};

/// How long a sender waits after `done` for the receiver's `ack`.
pub(crate) const ACK_TIMEOUT: Duration = Duration::from_secs(5);
/// The same wait after a file batch sent to a peer that advertises `ack`. Such
/// a peer acknowledges only after its last file is on disk, and it may still
/// be flushing megabytes of buffered data to slow storage when the sender has
/// finished writing; a timeout here is reported as a failure, so it gets the
/// receiver's full control-frame budget.
pub(crate) const BATCH_ACK_TIMEOUT: Duration = Duration::from_secs(30);

/// Short reason sent to the (unauthenticated) peer in a negative
/// acknowledgement. A storage error's text holds absolute paths, free-space
/// figures and OS detail that the sender has no business seeing: the peer
/// gets the category, and the full error stays in the local log.
pub(crate) fn nack_reason(error: &AppError) -> &'static str {
    match error {
        AppError::DiskFull { .. } => "not enough disk space",
        AppError::Storage(_) => "could not write file",
        AppError::Context { source, .. } => nack_reason(source),
        _ => "transfer was interrupted",
    }
}

/// Sent when a unit arrived but could not be handed to the app.
const NACK_NOT_DELIVERED: &str = "receiver could not process the message";

/// At most `max_bytes` of `text`, cut on a character boundary.
fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    let end = text.floor_char_boundary(max_bytes);
    text.get(..end).unwrap_or(text).to_string()
}

/// After `done`, wait for the receiver's acknowledgement of `id`.
/// LanDrop 1.8.x receivers close right after `done`, so EOF returns at once.
pub(crate) async fn await_ack(
    conn: &mut Connection,
    id: &str,
    wait: Duration,
) -> Result<SendStatus, AppError> {
    match time::timeout(wait, conn.recv_message()).await {
        Ok(Ok(Some(Message::Ack {
            id: acked,
            ok,
            error,
        }))) if acked == id => {
            if ok {
                Ok(SendStatus::Delivered)
            } else {
                Err(AppError::Rejected(
                    error
                        .filter(|error| !error.trim().is_empty())
                        .unwrap_or_else(|| "The receiver rejected the message".into()),
                ))
            }
        }
        // EOF, timeout, a reset after `done`, or an unrelated frame: the unit
        // was written in full but its commit cannot be confirmed. A peer that
        // advertises `ack` always answers, so for it this is a failure the
        // user can retry (receivers merge a retry by its id). A 1.8.x peer
        // never answers; for it "sent" is all that can be said.
        _ if conn.is_ack_capable() => Err(AppError::DeliveryUnconfirmed),
        _ => Ok(SendStatus::Sent),
    }
}

/// Receiver side: acknowledge a committed (or failed) unit that carried an id.
pub(crate) async fn send_ack(
    conn: &mut Connection,
    id: &str,
    result: Result<(), &str>,
) -> Result<(), AppError> {
    let (ok, error) = match result {
        Ok(()) => (true, None),
        Err(error) => (false, Some(truncate_utf8(error, MAX_ACK_ERROR_BYTES))),
    };
    conn.send_message(&Message::Ack {
        id: id.to_string(),
        ok,
        error,
    })
    .await
}

/// Acknowledge a unit only when it was committed and its event reached the
/// app; refuse it otherwise. Units without an id (1.8.x senders) get no
/// frame. Returns the local error to log, if any.
pub(crate) async fn ack_committed_unit<E: std::fmt::Display>(
    conn: &mut Connection,
    id: Option<&str>,
    emitted: Result<(), E>,
) -> Result<(), AppError> {
    let outcome = emitted.map_err(|error| {
        AppError::internal(format!(
            "Received unit could not be delivered to the app: {error}"
        ))
    });
    if let Some(id) = id {
        let reply = outcome.as_ref().map(|_| ()).map_err(|_| NACK_NOT_DELIVERED);
        // An `ack`-capable sender that does not get this frame reports the
        // unit as unconfirmed although it was committed here.
        crate::logging::warn_on_err(
            send_ack(conn, id, reply).await,
            "acknowledge a received unit",
        );
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::{AppError, Connection, Message, SendStatus};
    use crate::session::outbound::{send_chat_on_connection, send_text_on_connection};
    use crate::test_support::{assert_within_a_tick, tcp_pair, v2_meta};
    use tokio::io::AsyncReadExt;

    #[tokio::test(flavor = "current_thread")]
    async fn ack_capable_peer_that_never_acknowledges_fails_the_send_at_the_timeout() {
        // The peer reads nothing and never answers, but keeps the socket open.
        let (client, _server) = tcp_pair().await;
        let mut connection = Connection::from_stream(client);
        connection.mark_ack_capable();
        tokio::time::pause();
        let started = tokio::time::Instant::now();
        let result = send_text_on_connection(&mut connection, "hello", &v2_meta("m-7")).await;
        let error = result.unwrap_err();
        assert!(matches!(error, AppError::DeliveryUnconfirmed), "{error:?}");
        assert_eq!(error.to_string(), "Delivery was not confirmed");
        assert_within_a_tick(started.elapsed(), super::ACK_TIMEOUT);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn legacy_peer_that_never_acknowledges_still_reports_sent_at_the_timeout() {
        let (client, _server) = tcp_pair().await;
        let mut connection = Connection::from_stream(client);
        tokio::time::pause();
        let started = tokio::time::Instant::now();
        let result = send_text_on_connection(&mut connection, "hello", &v2_meta("m-8")).await;
        assert_eq!(result.unwrap(), SendStatus::Sent);
        assert_within_a_tick(started.elapsed(), super::ACK_TIMEOUT);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn ack_capable_peer_closing_without_an_ack_fails_the_send() {
        use crate::wire::frame::ChatEvent;
        for kind in ["text", "chat"] {
            let (client, mut server) = tcp_pair().await;
            let mut connection = Connection::from_stream(client);
            connection.mark_ack_capable();
            // Reads the unit, then closes without acknowledging it.
            let peer = async {
                let mut sink = Vec::new();
                let _ = tokio::time::timeout(
                    std::time::Duration::from_millis(200),
                    server.read_to_end(&mut sink),
                )
                .await;
                drop(server);
            };
            let send = async {
                if kind == "text" {
                    send_text_on_connection(&mut connection, "hello", &v2_meta("m-9")).await
                } else {
                    send_chat_on_connection(&mut connection, ChatEvent::Delete { id: "m-9".into() })
                        .await
                }
            };
            let (result, ()) = tokio::join!(send, peer);
            assert!(
                matches!(result.unwrap_err(), AppError::DeliveryUnconfirmed),
                "{kind}"
            );
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn receiver_acknowledges_only_units_whose_event_was_delivered() {
        for (emitted, expect_ok) in [(Ok(()), true), (Err("webview is gone"), false)] {
            let (mut client, server) = tcp_pair().await;
            let mut connection = Connection::from_stream(server);
            let outcome = super::ack_committed_unit(&mut connection, Some("m-10"), emitted).await;
            assert_eq!(outcome.is_ok(), expect_ok);
            drop(connection);
            let mut raw = Vec::new();
            client.read_to_end(&mut raw).await.unwrap();
            let Message::Ack { id, ok, error } = serde_json::from_slice(&raw[4..]).unwrap() else {
                panic!("expected an ack frame");
            };
            assert_eq!(id, "m-10");
            assert_eq!(ok, expect_ok);
            if !expect_ok {
                // The local failure detail is logged, never sent to the peer.
                let error = error.unwrap();
                assert!(!error.contains("webview"), "{error}");
                assert!(outcome.unwrap_err().to_string().contains("webview is gone"));
            }
        }
        // A unit without an id (1.8.x sender) gets no frame at all.
        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);
        assert!(
            super::ack_committed_unit(&mut connection, None, Err("failed"))
                .await
                .is_err()
        );
        drop(connection);
        let mut raw = Vec::new();
        client.read_to_end(&mut raw).await.unwrap();
        assert!(raw.is_empty());
    }

    #[test]
    fn negative_acknowledgements_carry_a_category_never_local_detail() {
        use super::nack_reason;
        let disk = AppError::DiskFull {
            needed: "4.2 GB".into(),
            available: "1.1 GB".into(),
        };
        assert_eq!(nack_reason(&disk), "not enough disk space");
        for storage in [
            r"Failed to create receive directory C:\Users\ann\Downloads\LanDrop: Access is denied.",
            r"Failed to resolve receive directory C:\Users\ann\Downloads: not found",
            r"Failed to inspect receive directory C:\Users\ann\Downloads\a: denied",
            "Receive directory escapes the configured root",
            "Receive path has no parent directory",
            "Receive path has no existing ancestor",
            "Path traversal detected",
            r"Failed to create partial receive file D:\Inbox\.landrop-x.part: denied",
            "Failed to allocate a unique partial receive file",
            "Failed to write received file: There is not enough space on the disk.",
            "Failed to flush received file: I/O error",
            r"Failed to finalize received file C:\Users\ann\Downloads\tax.pdf: Access is denied.",
            r"Failed to inspect receive path C:\Users\ann\Downloads\tax.pdf: denied",
            r"Could not choose a unique destination for C:\Users\ann\Downloads\tax.pdf",
            "Android receive storage is unavailable",
            "File size exceeds supported disk-space accounting",
            "Failed to check disk space: task failed",
        ] {
            let error = AppError::storage(storage);
            assert_eq!(nack_reason(&error), "could not write file", "{storage}");
            // Naming the step around the error does not change its category.
            assert_eq!(
                nack_reason(&error.context("Batch receive error")),
                "could not write file",
                "{storage}"
            );
        }
        for network in [
            AppError::protocol("Peer closed the connection before the file was complete"),
            AppError::timeout("File transfer stalled: 12 bytes in 30 s"),
            AppError::protocol("Batch ended early after 1 of 2 files"),
            AppError::timeout("Timed out waiting for a control message"),
            AppError::io(
                "Failed to receive file data",
                std::io::Error::from(std::io::ErrorKind::ConnectionReset),
            ),
            AppError::connection("Tailscale route changed; reconnect before sending again"),
            AppError::internal("anything else"),
        ] {
            assert_eq!(
                nack_reason(&network),
                "transfer was interrupted",
                "{network}"
            );
        }
    }

    #[test]
    fn nack_text_is_cut_on_a_character_boundary() {
        use super::truncate_utf8;
        assert_eq!(truncate_utf8("short", 1024), "short");
        assert_eq!(truncate_utf8("abcdef", 3), "abc");
        // "é" is two bytes: a cut inside it backs up to the boundary before it.
        assert_eq!(truncate_utf8("aé", 2), "a");
        assert_eq!(truncate_utf8("aé", 3), "aé");
        assert_eq!(truncate_utf8("🦀", 3), "");
        assert_eq!(truncate_utf8("", 0), "");
    }
}
