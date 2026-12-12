//! Sending: a text, a chat event or a file batch on a verified connection.

use serde::Serialize;
use std::future::Future;
use std::path::{Path, PathBuf};
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;
use walkdir::WalkDir;

use super::ack::{ACK_TIMEOUT, BATCH_ACK_TIMEOUT, await_ack};
use super::progress::{ProgressSink, SendProgress};
use crate::error::AppError;
use crate::events::LogLevel;
use crate::wire::conn::{CONTROL_IO_TIMEOUT, Connection, FILE_IDLE_TIMEOUT};
use crate::wire::frame::{
    CHUNK_SIZE, ChatEvent, MAX_BATCH_FILES, MAX_TEXT_BYTES, Message, VoiceMeta, ensure_frame_fits,
};

/// Result of a send that completed without error.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum SendStatus {
    /// The receiver acknowledged committing the unit.
    Delivered,
    /// Unit without an id, written in full without requesting a receipt.
    Sent,
    /// The peer does not support this operation (chat frame to a non-`chat2` peer).
    Unsupported,
}

/// Optional v2 identifiers carried by a text or batch unit.
#[derive(Debug, Clone, Default)]
pub(crate) struct UnitMeta {
    pub(crate) id: Option<String>,
    pub(crate) reply_to: Option<String>,
    pub(crate) reply_preview: Option<String>,
    /// A batch only: the one file is a voice note.
    pub(crate) voice: Option<VoiceMeta>,
}

/// Refuse, before connecting, a text whose frame cannot be sent. The limit
/// applies to the encoded frame: JSON escapes (quotes, backslashes, control
/// characters) and the optional fields all count, so a text can be within
/// `MAX_TEXT_BYTES` and still not fit.
pub(crate) fn ensure_sendable_text(text: &str, meta: &UnitMeta) -> Result<(), AppError> {
    if text.len() > MAX_TEXT_BYTES {
        return Err(AppError::TextTooLong);
    }
    ensure_frame_fits(&Message::Text {
        text: text.to_string(),
        id: meta.id.clone(),
        reply_to: meta.reply_to.clone(),
        reply_preview: meta.reply_preview.clone(),
        // The widest timestamp, so the real one always fits.
        sent_at: meta.id.as_ref().map(|_| u64::MAX),
    })
}

/// Refuse, before connecting, a chat event whose frame cannot be sent.
pub(crate) fn ensure_sendable_chat(event: &ChatEvent) -> Result<(), AppError> {
    if let ChatEvent::Edit { text, .. } = event
        && text.len() > MAX_TEXT_BYTES
    {
        return Err(AppError::TextTooLong);
    }
    ensure_frame_fits(&event.clone().into_message())
}

/// Run `work` until it finishes or `cancel` fires. Cancelling drops the work
/// future, which closes its connection; the receiver then sees an incomplete
/// transfer and removes its partial file.
pub(crate) async fn with_cancel<T>(
    cancel: Option<&CancellationToken>,
    work: impl Future<Output = Result<T, AppError>>,
) -> Result<T, AppError> {
    let Some(cancel) = cancel else {
        return work.await;
    };
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(AppError::Cancelled),
        result = work => result,
    }
}

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

pub(crate) async fn send_text_on_connection(
    conn: &mut Connection,
    text: &str,
    meta: &UnitMeta,
) -> Result<SendStatus, AppError> {
    conn.send_message(&Message::Text {
        text: text.to_string(),
        id: meta.id.clone(),
        reply_to: meta.reply_to.clone(),
        reply_preview: meta.reply_preview.clone(),
        // Only v2 sends (with an id) carry a timestamp, so id-less sends keep
        // the exact 1.8.x frame.
        sent_at: meta.id.as_ref().map(|_| now_unix_ms()),
    })
    .await?;
    conn.send_message(&Message::Done).await?;
    match &meta.id {
        Some(id) => await_ack(conn, id, ACK_TIMEOUT).await,
        None => Ok(SendStatus::Sent),
    }
}

/// Send one chat event (edit/delete/react). Callers must have checked that
/// the peer advertises `chat2`.
pub(crate) async fn send_chat_on_connection(
    conn: &mut Connection,
    event: ChatEvent,
) -> Result<SendStatus, AppError> {
    let id = event.id().to_string();
    conn.send_message(&event.into_message()).await?;
    conn.send_message(&Message::Done).await?;
    await_ack(conn, &id, ACK_TIMEOUT).await
}

fn private_identity_path(path: &Path) -> bool {
    use crate::wire::secure::{KEY_FILE, PRIVATE_DIR};
    path.file_name().is_some_and(|name| {
        name.eq_ignore_ascii_case(KEY_FILE) || name.eq_ignore_ascii_case(PRIVATE_DIR)
    }) || path
        .parent()
        .and_then(Path::file_name)
        .is_some_and(|name| name.eq_ignore_ascii_case(PRIVATE_DIR))
}

/// Resolve the files to send (folders walked, symlinks skipped) and their
/// combined size. Synchronous filesystem work: run on the blocking pool.
fn collect_send_entries(paths: &[String]) -> Result<(Vec<(String, PathBuf)>, u64), AppError> {
    let mut file_entries: Vec<(String, PathBuf)> = Vec::new();

    for path_str in paths {
        let path = Path::new(path_str);
        if private_identity_path(path) {
            return Err(AppError::Security("LanDrop's private key cannot be sent."));
        }

        if path
            .symlink_metadata()
            .is_ok_and(|m| m.file_type().is_symlink())
        {
            continue;
        }

        if path.is_dir() {
            let dir_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("folder")
                .to_string();

            for entry in WalkDir::new(path)
                .follow_links(false)
                .into_iter()
                .filter_entry(|entry| !private_identity_path(entry.path()))
                .filter_map(|e| e.ok())
            {
                if entry.file_type().is_file() {
                    let rel = entry.path().strip_prefix(path).unwrap_or(entry.path());
                    let name = format!("{}/{}", dir_name, rel.to_string_lossy().replace('\\', "/"));
                    file_entries.push((name, entry.path().to_path_buf()));
                }
            }
        } else if path.is_file() {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file")
                .to_string();
            file_entries.push((name, path.to_path_buf()));
        } else {
            // File doesn't exist or can't be accessed — report error instead of silently skipping
            return Err(AppError::invalid_input(format!(
                "File not accessible: {}",
                path.display()
            )));
        }
    }

    if file_entries.is_empty() {
        return Err(AppError::invalid_input("No files to send"));
    }

    let mut total = 0u64;
    for (_, fp) in &file_entries {
        let metadata = std::fs::metadata(fp).map_err(|e| {
            AppError::io(format!("Failed to read metadata for {}", fp.display()), e)
        })?;
        total = total.checked_add(metadata.len()).ok_or_else(|| {
            AppError::invalid_input("Combined transfer size exceeds protocol capacity")
        })?;
    }
    Ok((file_entries, total))
}

/// The files of one batch, resolved before any connection is opened.
struct BatchPlan {
    /// Wire name (`folder/sub/file.txt` or `file.txt`) and source path.
    files: Vec<(String, PathBuf)>,
    total_bytes: u64,
    count: u32,
}

/// Walk the sources on the blocking pool and check the batch fits the
/// protocol. Failures are logged here: the user picked these files.
async fn plan_batch(paths: &[String], sink: ProgressSink<'_>) -> Result<BatchPlan, AppError> {
    let owned_paths = paths.to_vec();
    let collected = tokio::task::spawn_blocking(move || collect_send_entries(&owned_paths))
        .await
        .map_err(|e| AppError::from(e).context("Failed to prepare files"))?;
    let (files, total_bytes) = match collected {
        Ok(collected) => collected,
        Err(error) => {
            if let Some(events) = sink.events {
                events.log(LogLevel::Error, &error.to_string());
            }
            return Err(error);
        }
    };

    let count = u32::try_from(files.len())
        .map_err(|_| AppError::invalid_input("Too many files for one transfer"))?;
    if count > MAX_BATCH_FILES {
        return Err(AppError::invalid_input(format!(
            "Batch contains too many files: {count} (maximum {MAX_BATCH_FILES})"
        )));
    }
    Ok(BatchPlan {
        files,
        total_bytes,
        count,
    })
}

/// Stream one file: its directory marker, its header, then its bytes. The
/// size sent is read from the opened handle, so header and bytes describe
/// the same file instance.
async fn send_one_file(
    conn: &mut Connection,
    name: &str,
    file_path: &Path,
    buf: &mut [u8],
    progress: &mut SendProgress<'_>,
) -> Result<(), AppError> {
    let mut file = tokio::fs::File::open(file_path)
        .await
        .map_err(|e| AppError::io(format!("Failed to open {}", file_path.display()), e))?;
    let metadata = file.metadata().await.map_err(|e| {
        AppError::io(
            format!("Failed to read metadata for {}", file_path.display()),
            e,
        )
    })?;
    if !metadata.is_file() {
        return Err(AppError::invalid_input(format!(
            "Transfer source is no longer a regular file: {}",
            file_path.display()
        )));
    }
    let size = metadata.len();

    conn.ensure_current_route()?;
    if let Some((dir_part, _)) = name.rsplit_once('/') {
        conn.write_message(&Message::Dir {
            name: dir_part.to_string(),
        })
        .await?;
    }
    conn.write_message(&Message::File {
        name: name.to_string(),
        size,
    })
    .await?;

    let mut remaining = size;
    while remaining > 0 {
        let to_read = remaining.min(buf.len() as u64) as usize;
        let n = file
            .read(buf.get_mut(..to_read).unwrap_or_default())
            .await
            .map_err(|e| AppError::io(format!("Failed to read {}", file_path.display()), e))?;
        if n == 0 {
            return Err(AppError::invalid_input(format!(
                "Source file ended early while sending {} ({} bytes still expected)",
                file_path.display(),
                remaining
            )));
        }
        conn.ensure_current_route()?;
        conn.write_file_chunk(buf.get(..n).unwrap_or_default())
            .await?;
        conn.ensure_current_route()?;
        remaining -= n as u64;
        progress.add_bytes(n as u64, name)?;
    }

    conn.flush(
        FILE_IDLE_TIMEOUT,
        "File transfer timed out while flushing data",
        "Failed to flush file data",
    )
    .await?;
    progress.finish_file();
    Ok(())
}

/// Prepare files before opening a verified connection, then send exactly
/// once: the batch header, each file, `done`, and for a unit with an id the
/// receiver's acknowledgement. `progress` reports `start` and each file; the
/// caller ends it with the outcome.
pub(crate) async fn send_files_on_connection<F>(
    paths: &[String],
    meta: &UnitMeta,
    progress: &mut SendProgress<'_>,
    connect: F,
) -> Result<SendStatus, AppError>
where
    F: Future<Output = Result<Connection, AppError>>,
{
    let plan = plan_batch(paths, progress.sink()).await?;
    let mut conn = connect.await?;
    progress.start(plan.total_bytes, plan.files.len());

    conn.ensure_current_route()?;
    // Always send batch header so receiver knows what to expect
    conn.write_message(&Message::Batch {
        count: plan.count,
        id: meta.id.clone(),
        reply_to: meta.reply_to.clone(),
        reply_preview: meta.reply_preview.clone(),
        voice: meta.voice.clone(),
    })
    .await?;

    let mut buf = vec![0u8; CHUNK_SIZE];
    for (name, file_path) in &plan.files {
        send_one_file(&mut conn, name, file_path, &mut buf, progress).await?;
    }

    // Always send Done so receiver knows the transfer is complete
    conn.ensure_current_route()?;
    conn.write_message(&Message::Done).await?;
    conn.flush(
        CONTROL_IO_TIMEOUT,
        "Timed out flushing transfer completion",
        "Failed to flush transfer completion",
    )
    .await?;

    match &meta.id {
        Some(id) => await_ack(&mut conn, id, BATCH_ACK_TIMEOUT).await,
        None => Ok(SendStatus::Sent),
    }
}

#[cfg(test)]
mod tests {
    use super::{AppError, MAX_TEXT_BYTES, Message};
    use crate::receive::files::receive_batch;
    use crate::session::ack::send_ack;
    use crate::session::progress::{ProgressSink, SendProgress};
    use crate::test_support::TestDevice;
    use crate::test_support::{assert_no_partial_files, test_directory, text_frame, v2_meta};
    use crate::wire::frame::{MAX_CONTROL_FRAME_BYTES, encode_frame};
    use std::net::Ipv4Addr;
    use tokio::net::TcpListener;

    #[test]
    fn private_identity_is_excluded_from_explicit_and_recursive_sends() {
        let device = TestDevice::new(uuid::Uuid::new_v4());
        let path = device
            .dir
            .join(crate::wire::secure::PRIVATE_DIR)
            .join(crate::wire::secure::KEY_FILE);
        assert!(super::collect_send_entries(&[path.to_string_lossy().into_owned()]).is_err());
        std::fs::write(device.dir.join("public.txt"), b"example").unwrap();
        let (files, _) =
            super::collect_send_entries(&[device.dir.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(files.len(), 1);
        assert!(files[0].1.ends_with("public.txt"));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn verified_connection_is_reused_for_text_payload() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let (alice, bob) = TestDevice::pair();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut connection = bob.receive(stream).await;
            assert!(
                matches!(connection.recv_message().await.unwrap(), Some(Message::Text { text, id: None, .. }) if text == "hello over the selected route")
            );
            assert!(matches!(
                connection.recv_message().await.unwrap(),
                Some(Message::Done)
            ));
        };
        let client = async {
            let mut connection = alice.security.connect(address, bob.id).await.unwrap();
            let status = super::send_text_on_connection(
                &mut connection,
                "hello over the selected route",
                &super::UnitMeta::default(),
            )
            .await
            .unwrap();
            assert_eq!(status, super::SendStatus::Sent);
        };
        tokio::join!(server, client);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn verified_connection_sends_and_receives_a_complete_file_batch() {
        let source = test_directory("route-source");
        let destination = test_directory("route-destination");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::create_dir_all(&destination).unwrap();
        let source_file = source.join("hello.txt");
        std::fs::write(&source_file, b"file payload over selected route").unwrap();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let (alice, bob) = TestDevice::pair();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut connection = bob.receive(stream).await;
            let Some(Message::Batch { count, .. }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected file batch");
            };
            let files = receive_batch(&mut connection, count, destination.to_str().unwrap(), false)
                .await
                .unwrap();
            assert_eq!(files.len(), 1);
            assert_eq!(
                std::fs::read(&files[0].1).unwrap(),
                b"file payload over selected route"
            );
        };
        let client = async {
            super::send_files_on_connection(
                &[source_file.to_string_lossy().into_owned()],
                &super::UnitMeta::default(),
                &mut SendProgress::new(ProgressSink::default()),
                alice.security.connect(address, bob.id),
            )
            .await
            .unwrap();
        };
        tokio::join!(server, client);
        std::fs::remove_dir_all(source).unwrap();
        std::fs::remove_dir_all(destination).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn v2_text_is_acknowledged_as_delivered() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let (alice, bob) = TestDevice::pair();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut connection = bob.receive(stream).await;
            let Some(Message::Text {
                text,
                id: Some(id),
                reply_to,
                reply_preview,
                sent_at,
            }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected v2 text");
            };
            assert_eq!(text, "hello");
            assert_eq!(reply_to.as_deref(), Some("earlier"));
            assert_eq!(reply_preview.as_deref(), Some("the earlier message"));
            assert!(sent_at.is_some_and(|ms| ms > 1_600_000_000_000));
            send_ack(&mut connection, &id, Ok(())).await.unwrap();
            assert!(matches!(
                connection.recv_message().await.unwrap(),
                Some(Message::Done)
            ));
        };
        let client = async {
            let mut connection = alice.security.connect(address, bob.id).await.unwrap();
            super::send_text_on_connection(&mut connection, "hello", &v2_meta("m-1")).await
        };
        let ((), status) = tokio::join!(server, client);
        assert_eq!(status.unwrap(), super::SendStatus::Delivered);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn encrypted_receiver_closing_after_done_never_fakes_delivery() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let (alice, bob) = TestDevice::pair();
        // Reads the unit, never acknowledges, closes.
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut connection = bob.receive(stream).await;
            assert!(matches!(
                connection.recv_message().await.unwrap(),
                Some(Message::Text { .. })
            ));
            assert!(matches!(
                connection.recv_message().await.unwrap(),
                Some(Message::Done)
            ));
        };
        let client = async {
            let mut connection = alice.security.connect(address, bob.id).await.unwrap();
            let started = std::time::Instant::now();
            let status =
                super::send_text_on_connection(&mut connection, "hello", &v2_meta("m-2")).await;
            (status, started.elapsed())
        };
        let ((), (status, elapsed)) = tokio::join!(server, client);
        assert!(matches!(status, Err(AppError::DeliveryUnconfirmed)));
        assert!(
            elapsed < std::time::Duration::from_secs(2),
            "EOF must not wait for the ack timeout: {elapsed:?}"
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn negative_ack_rejects_the_send_with_the_receiver_error() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let (alice, bob) = TestDevice::pair();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut connection = bob.receive(stream).await;
            let _ = connection.recv_message().await.unwrap();
            send_ack(&mut connection, "m-3", Err("Not enough disk space"))
                .await
                .unwrap();
            let _ = connection.recv_message().await;
        };
        let client = async {
            let mut connection = alice.security.connect(address, bob.id).await.unwrap();
            super::send_text_on_connection(&mut connection, "hello", &v2_meta("m-3")).await
        };
        let ((), status) = tokio::join!(server, client);
        let error = status.unwrap_err();
        assert!(matches!(error, AppError::Rejected(_)), "{error:?}");
        assert_eq!(error.to_string(), "Not enough disk space");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn v2_batch_carries_its_id_and_is_acknowledged() {
        let source = test_directory("ack-source");
        let destination = test_directory("ack-destination");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::create_dir_all(&destination).unwrap();
        let source_file = source.join("photo.jpg");
        std::fs::write(&source_file, b"not really a jpeg").unwrap();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let (alice, bob) = TestDevice::pair();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut connection = bob.receive(stream).await;
            let Some(Message::Batch {
                count,
                id: Some(id),
                reply_to,
                reply_preview,
                voice,
            }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected v2 batch");
            };
            assert_eq!(reply_to.as_deref(), Some("earlier"));
            assert_eq!(reply_preview.as_deref(), Some("the earlier message"));
            assert_eq!(voice, None);
            let files = receive_batch(&mut connection, count, destination.to_str().unwrap(), false)
                .await
                .unwrap();
            assert_eq!(files.len(), 1);
            send_ack(&mut connection, &id, Ok(())).await.unwrap();
        };
        let paths = [source_file.to_string_lossy().into_owned()];
        let meta = v2_meta("m-4");
        let mut progress = SendProgress::new(ProgressSink::default());
        let client = super::send_files_on_connection(
            &paths,
            &meta,
            &mut progress,
            alice.security.connect(address, bob.id),
        );
        let ((), status) = tokio::join!(server, client);
        assert_eq!(status.unwrap(), super::SendStatus::Delivered);
        std::fs::remove_dir_all(source).unwrap();
        std::fs::remove_dir_all(destination).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_voice_note_batch_carries_its_metadata() {
        use crate::wire::frame::VoiceMeta;
        let source = test_directory("voice-source");
        std::fs::create_dir_all(&source).unwrap();
        let source_file = source.join("voice-note-1.m4a");
        std::fs::write(&source_file, b"aac").unwrap();
        let voice = VoiceMeta {
            duration_ms: 1800,
            waveform: "gICA".into(),
        };
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let (alice, bob) = TestDevice::pair();
        let expected = voice.clone();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut connection = bob.receive(stream).await;
            let Some(Message::Batch {
                count: 1,
                id: Some(id),
                voice: Some(received),
                ..
            }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected a voice batch");
            };
            assert_eq!(received, expected);
            let destination = test_directory("voice-destination");
            receive_batch(&mut connection, 1, destination.to_str().unwrap(), false)
                .await
                .unwrap();
            send_ack(&mut connection, &id, Ok(())).await.unwrap();
            std::fs::remove_dir_all(destination).unwrap();
        };
        let paths = [source_file.to_string_lossy().into_owned()];
        let meta = super::UnitMeta {
            voice: Some(voice),
            ..v2_meta("m-voice")
        };
        let mut progress = SendProgress::new(ProgressSink::default());
        let client = super::send_files_on_connection(
            &paths,
            &meta,
            &mut progress,
            alice.security.connect(address, bob.id),
        );
        let ((), status) = tokio::join!(server, client);
        assert_eq!(status.unwrap(), super::SendStatus::Delivered);
        std::fs::remove_dir_all(source).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn chat_event_round_trips_and_is_acknowledged() {
        use crate::wire::frame::ChatEvent;

        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let (alice, bob) = TestDevice::pair();
        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut connection = bob.receive(stream).await;
            let Some(Message::Chat {
                kind,
                id,
                text,
                emoji,
            }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected chat frame");
            };
            let event = ChatEvent::from_frame(&kind, id.clone(), text, emoji);
            send_ack(&mut connection, &id, Ok(())).await.unwrap();
            assert!(matches!(
                connection.recv_message().await.unwrap(),
                Some(Message::Done)
            ));
            event
        };
        let client = async {
            let mut connection = alice.security.connect(address, bob.id).await.unwrap();
            super::send_chat_on_connection(
                &mut connection,
                ChatEvent::Edit {
                    id: "m-5".into(),
                    text: "corrected".into(),
                },
            )
            .await
        };
        let (event, status) = tokio::join!(server, client);
        assert_eq!(status.unwrap(), super::SendStatus::Delivered);
        assert_eq!(
            event,
            Some(ChatEvent::Edit {
                id: "m-5".into(),
                text: "corrected".into()
            })
        );
    }

    #[tokio::test(flavor = "current_thread")]
    async fn cancelling_mid_file_rejects_with_cancelled_and_receiver_cleans_up() {
        let source = test_directory("cancel-source");
        let destination = test_directory("cancel-destination");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::create_dir_all(&destination).unwrap();
        let source_file = source.join("large.bin");
        // Sparse/lazily zeroed: large enough that it cannot finish before the
        // cancel lands, without writing it to disk first.
        std::fs::File::create(&source_file)
            .unwrap()
            .set_len(256 * 1024 * 1024)
            .unwrap();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let (alice, bob) = TestDevice::pair();
        let cancel = tokio_util::sync::CancellationToken::new();

        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut connection = bob.receive(stream).await;
            let Some(Message::Batch { count, .. }) = connection.recv_message().await.unwrap()
            else {
                panic!("expected batch");
            };
            receive_batch(&mut connection, count, destination.to_str().unwrap(), false).await
        };
        let paths = [source_file.to_string_lossy().into_owned()];
        let meta = v2_meta("m-6");
        let mut progress = SendProgress::new(ProgressSink::default());
        let client = super::with_cancel(
            Some(&cancel),
            super::send_files_on_connection(
                &paths,
                &meta,
                &mut progress,
                alice.security.connect(address, bob.id),
            ),
        );
        // Cancel once the receiver has started writing the file.
        let canceller = async {
            loop {
                let receiving = std::fs::read_dir(&destination)
                    .unwrap()
                    .filter_map(Result::ok)
                    .any(|entry| entry.file_name().to_string_lossy().ends_with(".part"));
                if receiving {
                    cancel.cancel();
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_millis(2)).await;
            }
        };
        let (received, sent, ()) = tokio::join!(server, client, canceller);
        let error = sent.unwrap_err();
        assert!(matches!(error, AppError::Cancelled), "{error:?}");
        // The frontend compares the rejection against this exact text.
        assert_eq!(error.to_string(), "cancelled");
        assert!(received.is_err(), "receiver must see the incomplete file");
        assert_no_partial_files(&destination);
        assert!(!destination.join("large.bin").exists());
        std::fs::remove_dir_all(source).unwrap();
        std::fs::remove_dir_all(destination).unwrap();
    }

    #[test]
    fn over_long_text_is_refused_before_sending_with_a_clear_error() {
        use super::{ensure_sendable_chat, ensure_sendable_text};
        use crate::wire::frame::ChatEvent;
        let too_long = |result: Result<(), AppError>| matches!(result, Err(AppError::TextTooLong));
        let plain = super::UnitMeta::default();
        assert!(ensure_sendable_text("hello", &plain).is_ok());
        assert!(ensure_sendable_text(&"a".repeat(900 * 1024), &v2_meta("m-1")).is_ok());

        // Within the receive limit, but the JSON frame around it is not.
        let near_limit = "a".repeat(MAX_TEXT_BYTES - 10);
        assert!(encode_frame(&text_frame(&near_limit)).is_err());
        assert!(too_long(ensure_sendable_text(&near_limit, &plain)));
        // Characters that JSON must escape double in size on the wire.
        let quotes = "\"".repeat(600 * 1024);
        assert!(too_long(ensure_sendable_text(&quotes, &plain)));
        // The optional fields count too.
        let with_meta = "a".repeat(MAX_CONTROL_FRAME_BYTES - 40);
        assert!(ensure_sendable_text(&with_meta, &plain).is_ok());
        assert!(too_long(ensure_sendable_text(&with_meta, &v2_meta("m-1"))));
        assert!(too_long(ensure_sendable_text(
            &"a".repeat(MAX_TEXT_BYTES + 1),
            &plain
        )));
        // Whatever is accepted really encodes.
        assert!(encode_frame(&text_frame(&with_meta)).is_ok());

        let edit = |text: String| ChatEvent::Edit {
            id: "m-1".into(),
            text,
        };
        assert!(ensure_sendable_chat(&edit("fixed".into())).is_ok());
        assert!(too_long(ensure_sendable_chat(&edit(near_limit))));
    }
}
