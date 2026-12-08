//! The one unit an admitted session carries: a text, a chat event, a
//! legacy file or a file batch, from its first frame to its acknowledgement.

use tauri::{AppHandle, Manager};

use super::ack::{ack_committed_unit, nack_reason, send_ack};
use super::progress::{ProgressSink, ReceiveProgress};
use crate::error::AppError;
use crate::events;
use crate::media::voice::voice_directory;
use crate::receive::files::{self, BatchTarget, ReceivedFiles};
use crate::settings::ReceiveDestination;
use crate::wire::conn::Connection;
use crate::wire::frame::{ChatEvent, Message, VoiceMeta, message_kind};

/// A session carries one unit (text, chat event, or file batch), as every
/// released sender since 1.2 sends it. After the unit only `done` may follow,
/// or a clean close where `allow_clean_eof` (legacy text senders). Anything
/// else ends the session, so one connection cannot loop units for ever.
pub(crate) async fn expect_unit_end(
    conn: &mut Connection,
    allow_clean_eof: bool,
) -> Result<(), AppError> {
    match conn.recv_message().await? {
        Some(Message::Done) => Ok(()),
        None if allow_clean_eof => Ok(()),
        None => Err(AppError::protocol(
            "Peer closed the session before sending Done",
        )),
        Some(other) => Err(AppError::protocol(format!(
            "Unexpected {} message after the unit; a session carries one unit",
            message_kind(&other)
        ))),
    }
}

/// What the Android notification says about a batch that wrote `received`
/// of the `count` files it announced.
fn batch_notification_body(received: &ReceivedFiles, count: u32, complete: bool) -> String {
    if received.is_voice() && complete {
        return "Voice message".to_string();
    }
    match (received.total(), received.listed().first(), complete) {
        (1, Some((name, _, _)), true) => format!("Received {name}"),
        (n, _, true) => format!("Received {n} items"),
        (n, _, false) => {
            format!("Received {n} of {count} items before the transfer failed")
        }
    }
}

/// The unit of an admitted session: whose it is and where its files go.
pub(super) struct InboundUnit<'a> {
    pub(super) conn: &'a mut Connection,
    pub(super) handle: &'a AppHandle,
    pub(super) sender_id: &'a str,
    pub(super) sender_alias: &'a str,
    pub(super) destination: &'a ReceiveDestination,
}

impl InboundUnit<'_> {
    /// A session carries exactly one unit, as every released sender sends it:
    /// `text`, `done` | `chat`, `done` | `batch`, files, `done`. Whatever
    /// follows the unit other than `done` ends the session with an error, so
    /// one connection cannot loop frames for ever. LanDrop 1.6.12 and older
    /// text senders close immediately after Text, so that one clean-EOF case
    /// is retained.
    pub(super) async fn receive(&mut self, first_message: Message) -> Result<(), AppError> {
        match first_message {
            Message::Text {
                text,
                id,
                reply_to,
                reply_preview,
                sent_at,
            } => self.text(text, id, reply_to, reply_preview, sent_at).await,
            Message::Chat {
                kind,
                id,
                text,
                emoji,
            } => self.chat(kind, id, text, emoji).await,
            Message::File { name, size } => self.legacy_file(name, size).await,
            Message::Batch {
                count,
                id,
                reply_to,
                reply_preview,
                voice,
            } => self.batch(count, id, reply_to, reply_preview, voice).await,
            Message::Dir { .. } => Err(AppError::protocol(
                "Unexpected directory marker outside a batch",
            )),
            Message::Done | Message::Ack { .. } | Message::Discover | Message::Identity { .. } => {
                Err(AppError::protocol(
                    "Unexpected control message at the start of a transfer",
                ))
            }
        }
    }

    async fn text(
        &mut self,
        text: String,
        id: Option<String>,
        reply_to: Option<String>,
        reply_preview: Option<String>,
        sent_at: Option<u64>,
    ) -> Result<(), AppError> {
        emit_android_receive_notification(
            self.handle,
            self.sender_alias,
            &notification_text_preview(&text),
        );
        let emitted = events::text_received(
            self.handle,
            &events::TextReceived {
                peer_id: self.sender_id,
                text: &text,
                id: id.as_deref(),
                reply_to: reply_to.as_deref(),
                reply_preview: reply_preview.as_deref(),
                sent_at,
            },
        );
        // Acknowledge v2 senders once the event reached the app, refuse
        // otherwise. 1.8.x senders send no id and therefore never receive
        // an unexpected frame.
        ack_committed_unit(self.conn, id.as_deref(), emitted).await?;
        expect_unit_end(self.conn, true).await?;
        Ok(())
    }

    /// An edit, delete or reaction.
    async fn chat(
        &mut self,
        kind: String,
        id: String,
        text: Option<String>,
        emoji: Option<String>,
    ) -> Result<(), AppError> {
        let ack_id = id.clone();
        match ChatEvent::from_frame(&kind, id, text, emoji) {
            Some(event) => {
                let emitted = events::chat_event(
                    self.handle,
                    &events::ChatEventReceived::new(self.sender_id, &event),
                );
                ack_committed_unit(self.conn, Some(&ack_id), emitted).await?;
            }
            None => {
                crate::logging::debug_on_err(
                    send_ack(self.conn, &ack_id, Err("Unsupported chat event")).await,
                    "refuse an unsupported chat event",
                );
            }
        }
        expect_unit_end(self.conn, false).await?;
        Ok(())
    }

    /// A file outside a batch. No released sender starts a session with a
    /// bare file, but the frame is part of protocol v1. It takes part in the
    /// same start/terminal activity contract as batches. The frontend uses it
    /// to avoid closing the app for an update mid-receive.
    async fn legacy_file(&mut self, name: String, size: u64) -> Result<(), AppError> {
        let mut progress = ReceiveProgress::new(
            ProgressSink {
                events: Some(self.handle),
                message_id: None,
                peer_id: Some(self.sender_id),
            },
            1,
        );
        progress.begin_file(size);
        progress.start();
        let path = match files::receive_file(
            self.conn,
            &name,
            size,
            &self.destination.folder,
            self.destination.sort_by_date,
            Some(&mut progress),
        )
        .await
        {
            Ok(path) => path,
            Err(error) => {
                progress.finish(Err(&error));
                return Err(error.context("File receive error"));
            }
        };
        progress.finish_file(&name);
        emit_android_receive_notification(
            self.handle,
            self.sender_alias,
            &format!("Received {}", name),
        );
        let mut received = ReceivedFiles::default();
        received.push(name, path, size);
        crate::logging::warn_on_err(
            events::files_received(
                self.handle,
                &events::FilesReceived::new(self.sender_id, &received),
            ),
            "deliver a received file to the app",
        );
        progress.finish(Ok(()));
        expect_unit_end(self.conn, false).await?;
        Ok(())
    }

    async fn batch(
        &mut self,
        count: u32,
        id: Option<String>,
        reply_to: Option<String>,
        reply_preview: Option<String>,
        voice: Option<VoiceMeta>,
    ) -> Result<(), AppError> {
        // A voice note is one audio file; anything else in a batch that
        // carried voice metadata is received as ordinary files.
        let voice_folder = voice
            .as_ref()
            .filter(|_| count == 1)
            .and_then(|_| self.handle.path().app_data_dir().ok())
            .map(|data_dir| voice_directory(&data_dir));
        let mut received = ReceivedFiles::default();
        let mut progress = ReceiveProgress::new(
            ProgressSink {
                events: Some(self.handle),
                message_id: id.as_deref(),
                peer_id: Some(self.sender_id),
            },
            count,
        );
        let outcome = files::receive_batch_into(
            self.conn,
            count,
            BatchTarget {
                folder: &self.destination.folder,
                sort_by_date: self.destination.sort_by_date,
                voice_folder: voice_folder.as_deref(),
            },
            &mut progress,
            &mut received,
        )
        .await;
        let mut emitted = Ok(());
        if !received.is_empty() {
            let body = batch_notification_body(&received, count, outcome.is_ok());
            emit_android_receive_notification(self.handle, self.sender_alias, &body);
            // Files already finalized on disk are reported even when the
            // batch fails later, so they appear in the conversation.
            emitted = events::files_received(
                self.handle,
                &events::FilesReceived::of_batch(
                    self.sender_id,
                    &received,
                    events::BatchOutcome {
                        partial: outcome.is_err(),
                        expected_files: count,
                        id: id.as_deref(),
                        reply_to: reply_to.as_deref(),
                        reply_preview: reply_preview.as_deref(),
                        voice: voice.as_ref(),
                    },
                ),
            );
        }
        if let Err(error) = outcome {
            progress.finish(Err(&error));
            crate::logging::warn_on_err(emitted, "deliver the files of a failed batch to the app");
            // Best effort: only reaches the sender if it is still
            // reading, i.e. the failure happened after its `done`. The
            // peer is not authenticated: it gets a category, while the
            // detail (paths, free space) stays in the local log.
            if let Some(id) = &id {
                crate::logging::debug_on_err(
                    send_ack(self.conn, id, Err(nack_reason(&error))).await,
                    "send a negative acknowledgement",
                );
            }
            return Err(error.context("Batch receive error"));
        }
        // The batch consumed its own `done`.
        ack_committed_unit(self.conn, id.as_deref(), emitted).await?;
        Ok(())
    }
}

#[cfg(target_os = "android")]
fn emit_android_receive_notification(handle: &AppHandle, title: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;

    let focused = handle
        .get_webview_window("main")
        .and_then(|window| window.is_focused().ok())
        .is_some_and(|focused| focused);
    if focused {
        return;
    }

    crate::logging::warn_on_err(
        handle
            .notification()
            .builder()
            .channel_id("landrop-incoming-v2")
            .title(title)
            .body(body)
            .group("landrop")
            .auto_cancel()
            .show(),
        "show the Android receive notification",
    );
}

#[cfg(not(target_os = "android"))]
fn emit_android_receive_notification(_handle: &AppHandle, _title: &str, _body: &str) {}

fn notification_text_preview(text: &str) -> String {
    const MAX_CHARS: usize = 160;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "New message received".to_string();
    }

    let mut preview: String = trimmed.chars().take(MAX_CHARS).collect();
    if trimmed.chars().count() > MAX_CHARS {
        preview.push_str("...");
    }
    preview
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{tcp_pair, text_frame, write_frame};

    #[test]
    fn builds_notification_previews_within_bounds() {
        assert_eq!(notification_text_preview("   "), "New message received");
        assert_eq!(notification_text_preview("  hello  "), "hello");

        let long = "a".repeat(300);
        let preview = notification_text_preview(&long);
        assert!(preview.ends_with("..."));
        assert_eq!(preview.chars().count(), 163);

        // Multi-byte input is truncated by chars, never mid-encoding.
        let emoji = "🦀".repeat(300);
        let preview = notification_text_preview(&emoji);
        assert!(preview.ends_with("..."));
        assert_eq!(preview.chars().count(), 163);
    }

    #[test]
    fn batch_notifications_name_one_file_count_several_and_admit_a_failure() {
        let received = |names: &[&str]| {
            let mut files = ReceivedFiles::default();
            for name in names {
                files.push((*name).to_string(), format!("D:\\Inbox\\{name}"), 1);
            }
            files
        };
        assert_eq!(
            batch_notification_body(&received(&["a.txt"]), 1, true),
            "Received a.txt"
        );
        assert_eq!(
            batch_notification_body(&received(&["a.txt", "b.txt"]), 2, true),
            "Received 2 items"
        );
        assert_eq!(
            batch_notification_body(&received(&["a.txt"]), 3, false),
            "Received 1 of 3 items before the transfer failed"
        );
        assert_eq!(
            batch_notification_body(&received(&["a.txt", "b.txt"]), 3, false),
            "Received 2 of 3 items before the transfer failed"
        );
        let mut voice = received(&["voice-note-1.m4a"]);
        voice.mark_voice();
        assert_eq!(batch_notification_body(&voice, 1, true), "Voice message");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_session_ends_after_its_unit() {
        // `done` ends the session.
        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);
        write_frame(&mut client, &Message::Done).await;
        assert!(super::expect_unit_end(&mut connection, false).await.is_ok());

        // A second unit on the same session is refused.
        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);
        write_frame(&mut client, &text_frame("again")).await;
        let error = super::expect_unit_end(&mut connection, true)
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("text"), "{error}");
        assert!(error.contains("one unit"), "{error}");

        // A clean close is accepted only where legacy text senders need it.
        let (client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);
        drop(client);
        assert!(super::expect_unit_end(&mut connection, true).await.is_ok());
        let (client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);
        drop(client);
        assert!(
            super::expect_unit_end(&mut connection, false)
                .await
                .is_err()
        );
    }
}
