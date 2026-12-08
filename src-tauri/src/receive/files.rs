//! Receiving file bodies: one file into its part file and then its final
//! name, a batch file by file, and the minimum-progress rule for both.

use std::path::Path;
#[cfg(not(target_os = "android"))]
use std::path::PathBuf;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::time;

use super::part_file::{create_partial_file, finalize_partial_file};
use super::routing::{check_disk_space, ensure_receive_directory, resolve_receive_base_dir};
use crate::error::AppError;
use crate::media::voice::received_voice_name;
use crate::platform::paths::sanitize_relative_path;
#[cfg(test)]
use crate::session::progress::ProgressSink;
use crate::session::progress::ReceiveProgress;
use crate::wire::conn::Connection;
use crate::wire::frame::{CHUNK_SIZE, MAX_BATCH_FILES, Message, message_kind};

const RECEIVE_WRITE_BUFFER_BYTES: usize = 1024 * 1024;

/// A file body must make progress: in every window of this length at least
/// `MIN_FILE_BYTES_PER_WINDOW` must arrive, or the file must complete. A read
/// timeout alone lets a sender hold a session slot for ever by sending one
/// byte just inside it. 64 KiB per 60 s is about 1 KiB/s (9 kbit/s), far
/// below any working LAN, Wi-Fi or relayed Tailscale link, so only a stalled
/// or deliberately dripping stream is dropped. A silence survives for one to
/// two windows, depending on where it falls (the 120 s read timeout of 2.0.1
/// allowed 120 s): a Wi-Fi drop that TCP rides out, or a sender whose disk
/// read blocks for a while, must not fail a large transfer.
const FILE_PROGRESS_WINDOW: Duration = Duration::from_secs(60);
const MIN_FILE_BYTES_PER_WINDOW: u64 = 64 * 1024;

/// Most entries a `lan_files_received` event lists; the rest are only counted
/// (`file_count`). A batch may hold 100,000 files with 4 KiB names; listing
/// them all would put hundreds of megabytes into one event.
pub(crate) const MAX_EVENT_FILES: usize = 200;

/// Files finalized by one receive.
#[derive(Default)]
pub(crate) struct ReceivedFiles {
    listed: Vec<(String, String, u64)>,
    total: u32,
    /// The one file was stored as a voice note.
    voice: bool,
}

impl ReceivedFiles {
    pub(crate) fn push(&mut self, name: String, path: String, size: u64) {
        self.total = self.total.saturating_add(1);
        if self.listed.len() < MAX_EVENT_FILES {
            self.listed.push((name, path, size));
        }
    }

    /// `(name, path, size)` of the files to list.
    pub(crate) fn listed(&self) -> &[(String, String, u64)] {
        &self.listed
    }

    /// Number of files written, listed or not.
    pub(crate) fn total(&self) -> u32 {
        self.total
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.total == 0
    }

    /// The batch's one file was stored in the voice-note folder.
    pub(crate) fn is_voice(&self) -> bool {
        self.voice
    }

    pub(crate) fn mark_voice(&mut self) {
        self.voice = true;
    }
}

/// Minimum-progress rule for one file body.
struct StallDetector {
    window_start: time::Instant,
    window_bytes: u64,
}

impl StallDetector {
    fn new(now: time::Instant) -> Self {
        Self {
            window_start: now,
            window_bytes: 0,
        }
    }

    /// When the current window ends; no read waits past it.
    fn deadline(&self) -> time::Instant {
        self.window_start + FILE_PROGRESS_WINDOW
    }

    fn add(&mut self, bytes: u64) {
        self.window_bytes = self.window_bytes.saturating_add(bytes);
    }

    /// Close the window if it has ended: an error when too little arrived in
    /// it, otherwise a fresh window starting at `now`.
    fn check(&mut self, now: time::Instant) -> Result<(), AppError> {
        if now < self.deadline() {
            return Ok(());
        }
        if self.window_bytes < MIN_FILE_BYTES_PER_WINDOW {
            return Err(AppError::timeout(format!(
                "File transfer stalled: {} bytes in {} s",
                self.window_bytes,
                FILE_PROGRESS_WINDOW.as_secs()
            )));
        }
        self.window_start = now;
        self.window_bytes = 0;
        Ok(())
    }
}

pub(crate) async fn receive_file(
    conn: &mut Connection,
    name: &str,
    size: u64,
    out_folder: &str,
    sort_by_date: bool,
    mut progress: Option<&mut ReceiveProgress<'_>>,
) -> Result<String, AppError> {
    let safe_name = sanitize_relative_path(name);
    #[cfg(target_os = "android")]
    let default_dir = if out_folder.is_empty() {
        use tauri::Manager;
        Some(
            progress
                .as_ref()
                .and_then(|progress| progress.handle())
                .ok_or_else(|| AppError::storage("Android receive storage is unavailable"))?
                .path()
                .app_data_dir()
                .map_err(|_| AppError::storage("Android receive storage is unavailable"))?
                .join("files")
                .join("received"),
        )
    } else {
        None
    };
    #[cfg(not(target_os = "android"))]
    let default_dir: Option<PathBuf> = None;
    let base_dir = resolve_receive_base_dir(out_folder, sort_by_date, default_dir.as_deref())?;
    let desired_out_path = base_dir.join(&safe_name);
    let parent = desired_out_path
        .parent()
        .ok_or_else(|| AppError::storage("Receive path has no parent directory"))?;
    let canonical_base = ensure_receive_directory(&base_dir, parent).await?;

    if let Ok(canonical_out) = desired_out_path.canonicalize()
        && !canonical_out.starts_with(&canonical_base)
    {
        return Err(AppError::storage("Path traversal detected"));
    }

    // A system call (and a child-free one), but it can block on a slow volume.
    let space_path = desired_out_path.clone();
    tokio::task::spawn_blocking(move || check_disk_space(&space_path, size))
        .await
        .map_err(|e| AppError::storage(format!("Failed to check disk space: {e}")))??;

    // The part file lives in the receive base directory (the root or its date
    // folder), not in a nested folder of the transfer: that is the one place
    // the startup sweep has to look. `part` deletes it on every exit that does
    // not finalize it, including this future being dropped mid-receive.
    let (file, mut part) = create_partial_file(&base_dir).await?;
    // Network reads arrive in small pieces; batch them into large disk writes.
    // Declared after `part`, so the handle is released before the file goes.
    let mut file = tokio::io::BufWriter::with_capacity(RECEIVE_WRITE_BUFFER_BYTES, file);
    let mut remaining = size;
    let mut buf = vec![0u8; CHUNK_SIZE];
    let mut stall = StallDetector::new(time::Instant::now());

    while remaining > 0 {
        let to_read = remaining.min(CHUNK_SIZE as u64) as usize;
        #[expect(
            clippy::indexing_slicing,
            reason = "to_read is at most CHUNK_SIZE, the length of buf"
        )]
        let read = loop {
            match conn
                .recv_raw_until(&mut buf[..to_read], stall.deadline())
                .await?
            {
                Some(read) => break read,
                // The window ended in silence: fail, or open the next window.
                None => stall.check(time::Instant::now())?,
            }
        };
        #[expect(
            clippy::indexing_slicing,
            reason = "a read returns at most the length of the slice it was given"
        )]
        let chunk = &buf[..read];
        file.write_all(chunk)
            .await
            .map_err(|e| AppError::storage(format!("Failed to write received file: {e}")))?;
        remaining -= read as u64;
        stall.add(read as u64);
        if remaining > 0 {
            stall.check(time::Instant::now())?;
        }
        if let Some(progress) = progress.as_deref_mut() {
            progress.add_bytes(read as u64, name);
        }
    }

    file.flush()
        .await
        .map_err(|e| AppError::storage(format!("Failed to flush received file: {e}")))?;

    // Close the handle before renaming; Windows does not permit renaming an open
    // file in all configurations.
    drop(file);

    let out_path = finalize_partial_file(&mut part, &desired_out_path).await?;

    Ok(out_path.to_string_lossy().to_string())
}

#[cfg(test)]
pub(crate) async fn receive_batch(
    conn: &mut Connection,
    count: u32,
    out_folder: &str,
    sort_by_date: bool,
) -> Result<Vec<(String, String, u64)>, AppError> {
    let mut files = ReceivedFiles::default();
    let mut progress = ReceiveProgress::new(ProgressSink::default(), count);
    receive_batch_into(
        conn,
        count,
        BatchTarget {
            folder: out_folder,
            sort_by_date,
            voice_folder: None,
        },
        &mut progress,
        &mut files,
    )
    .await?;
    Ok(files.listed)
}

/// Where the files of a batch go.
#[derive(Clone, Copy)]
pub(crate) struct BatchTarget<'a> {
    /// The receive folder; empty for the platform default.
    pub(crate) folder: &'a str,
    pub(crate) sort_by_date: bool,
    /// For a batch that carried voice metadata: the voice-note folder. Its
    /// file goes there if the batch holds exactly one, and that one qualifies
    /// (`received_voice_name`); otherwise the batch is ordinary files.
    pub(crate) voice_folder: Option<&'a Path>,
}

/// Receive a batch, pushing each finalized file into `files` as soon as it is on
/// disk. On error, `files` still lists everything already written so the caller
/// can surface it instead of leaving untracked files in the receive folder.
pub(crate) async fn receive_batch_into(
    conn: &mut Connection,
    count: u32,
    target: BatchTarget<'_>,
    progress: &mut ReceiveProgress<'_>,
    files: &mut ReceivedFiles,
) -> Result<(), AppError> {
    // Emit before validation: the caller emits a terminal error even for an
    // invalid batch. Every terminal event must have its own matching start,
    // otherwise it can incorrectly decrement a different active receive.
    progress.start();

    if count > MAX_BATCH_FILES {
        return Err(AppError::protocol(format!(
            "Batch contains too many files: {count} (maximum {MAX_BATCH_FILES})"
        )));
    }
    files.listed.reserve((count as usize).min(MAX_EVENT_FILES));

    for file_index in 0..count {
        let msg = recv_required_message(conn, "batch item").await?;
        let (name, size) = match msg {
            Message::Dir { .. } => {
                match recv_required_message(conn, "file after directory marker").await? {
                    Message::File { name, size } => (name, size),
                    other => {
                        return Err(AppError::protocol(format!(
                            "Expected file after directory marker, received {}",
                            message_kind(&other)
                        )));
                    }
                }
            }
            Message::File { name, size } => (name, size),
            Message::Done => {
                return Err(AppError::protocol(format!(
                    "Batch ended early after {} of {count} files",
                    files.total()
                )));
            }
            other => {
                return Err(AppError::protocol(format!(
                    "Unexpected {} message in batch at item {}",
                    message_kind(&other),
                    file_index + 1
                )));
            }
        };

        progress.begin_file(size);
        let voice = target
            .voice_folder
            .filter(|_| count == 1)
            .and_then(|folder| Some((folder, received_voice_name(&name, size)?)));
        let path = match &voice {
            Some((folder, stored_name)) => {
                receive_file(
                    conn,
                    stored_name,
                    size,
                    &folder.to_string_lossy(),
                    false,
                    Some(&mut *progress),
                )
                .await?
            }
            None => {
                receive_file(
                    conn,
                    &name,
                    size,
                    target.folder,
                    target.sort_by_date,
                    Some(&mut *progress),
                )
                .await?
            }
        };
        progress.finish_file(&name);
        if voice.is_some() {
            files.mark_voice();
        }
        files.push(name, path, size);
    }

    match recv_required_message(conn, "batch completion").await? {
        Message::Done => {}
        other => {
            return Err(AppError::protocol(format!(
                "Expected batch completion, received {}",
                message_kind(&other)
            )));
        }
    }

    progress.finish(Ok(()));

    Ok(())
}

async fn recv_required_message(conn: &mut Connection, context: &str) -> Result<Message, AppError> {
    conn.recv_message()
        .await?
        .ok_or_else(|| AppError::protocol(format!("Peer closed before sending {context}")))
}

#[cfg(test)]
mod tests {
    use super::{receive_batch, receive_file};
    use crate::error::AppError;
    use crate::session::ack::nack_reason;
    use crate::test_support::{
        assert_no_partial_files, assert_within_a_tick, eventually, part_files_in, tcp_pair,
        test_directory, write_frame,
    };
    use crate::wire::conn::Connection;
    use crate::wire::frame::Message;
    use std::path::PathBuf;
    use tokio::io::AsyncWriteExt;

    #[tokio::test(flavor = "current_thread")]
    async fn completed_receive_is_renamed_without_overwriting() {
        let directory = test_directory("complete");
        std::fs::create_dir_all(&directory).expect("create test directory");
        std::fs::write(directory.join("script.sh"), b"existing").expect("create existing file");

        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);
        let payload = b"received content";
        let folder = directory.to_string_lossy().into_owned();

        let send = async {
            client.write_all(payload).await.expect("write file payload");
            client.shutdown().await.expect("close client stream");
        };
        let receive = receive_file(
            &mut connection,
            "script.sh",
            payload.len() as u64,
            &folder,
            false,
            None,
        );

        let (received_path, ()) = tokio::join!(receive, send);
        let received_path = PathBuf::from(received_path.expect("receive complete file"));
        assert_eq!(
            received_path.file_name().and_then(|name| name.to_str()),
            Some("script (1).sh")
        );
        assert_eq!(
            std::fs::read(directory.join("script.sh")).expect("read original file"),
            b"existing"
        );
        assert_eq!(
            std::fs::read(&received_path).expect("read received file"),
            payload
        );
        assert_no_partial_files(&directory);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&received_path)
                .expect("read received permissions")
                .permissions()
                .mode();
            assert_eq!(mode & 0o111, 0, "received script became executable");
        }

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn interrupted_receive_removes_partial_file() {
        let directory = test_directory("interrupted");
        std::fs::create_dir_all(&directory).expect("create test directory");

        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);
        let payload = b"short";
        let folder = directory.to_string_lossy().into_owned();

        let send = async {
            client
                .write_all(payload)
                .await
                .expect("write partial payload");
            client.shutdown().await.expect("close client stream");
        };
        let receive = receive_file(
            &mut connection,
            "incomplete.bin",
            (payload.len() + 10) as u64,
            &folder,
            false,
            None,
        );

        let (received_path, ()) = tokio::join!(receive, send);
        let error = received_path
            .expect_err("interrupted receive should fail")
            .to_string();
        assert!(error.contains("before the file was complete"), "{error}");
        assert!(!directory.join("incomplete.bin").exists());
        assert_no_partial_files(&directory);

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[cfg(unix)]
    #[tokio::test(flavor = "current_thread")]
    async fn symlinked_receive_parent_cannot_escape_root() {
        use std::os::unix::fs::symlink;

        let directory = test_directory("symlink-root");
        let outside = test_directory("symlink-outside");
        std::fs::create_dir_all(&directory).expect("create receive root");
        std::fs::create_dir_all(&outside).expect("create outside directory");
        symlink(&outside, directory.join("escape")).expect("create escaping symlink");

        let (_client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);
        let folder = directory.to_string_lossy().into_owned();
        let result = receive_file(
            &mut connection,
            "escape/nested/file.bin",
            0,
            &folder,
            false,
            None,
        )
        .await;

        let error = result
            .expect_err("escaping symlink should be rejected")
            .to_string();
        assert!(error.contains("escapes the configured root"), "{error}");
        assert!(
            !outside.join("nested").exists(),
            "receive created directories outside the configured root"
        );

        std::fs::remove_dir_all(directory).expect("remove receive root");
        std::fs::remove_dir_all(outside).expect("remove outside directory");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn receives_batch_with_directory_markers() {
        let directory = test_directory("batch-happy");
        std::fs::create_dir_all(&directory).expect("create test directory");
        let folder = directory.to_string_lossy().into_owned();

        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);

        let send = async {
            // Item 1 arrives inside a folder, item 2 is a loose file.
            write_frame(
                &mut client,
                &Message::Dir {
                    name: "docs".into(),
                },
            )
            .await;
            write_frame(
                &mut client,
                &Message::File {
                    name: "docs/a.txt".into(),
                    size: 5,
                },
            )
            .await;
            client.write_all(b"hello").await.expect("write a.txt body");
            write_frame(
                &mut client,
                &Message::File {
                    name: "b.txt".into(),
                    size: 3,
                },
            )
            .await;
            client.write_all(b"abc").await.expect("write b.txt body");
            write_frame(&mut client, &Message::Done).await;
            client.shutdown().await.expect("close client stream");
        };

        let (files, ()) = tokio::join!(receive_batch(&mut connection, 2, &folder, false), send);
        let files = files.expect("batch receive succeeds");

        assert_eq!(files.len(), 2);
        assert_eq!(files[0].0, "docs/a.txt");
        assert_eq!(files[0].2, 5);
        assert_eq!(files[1].0, "b.txt");
        assert_eq!(files[1].2, 3);
        assert_eq!(
            std::fs::read(directory.join("docs").join("a.txt")).expect("read nested file"),
            b"hello"
        );
        assert_eq!(
            std::fs::read(directory.join("b.txt")).expect("read loose file"),
            b"abc"
        );
        assert_no_partial_files(&directory);

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn batch_rejects_early_done() {
        let directory = test_directory("batch-early-done");
        std::fs::create_dir_all(&directory).expect("create test directory");
        let folder = directory.to_string_lossy().into_owned();

        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);

        let send = async {
            write_frame(
                &mut client,
                &Message::File {
                    name: "only.txt".into(),
                    size: 2,
                },
            )
            .await;
            client.write_all(b"ok").await.expect("write body");
            // Promised two files, terminates after one.
            write_frame(&mut client, &Message::Done).await;
            client.shutdown().await.expect("close client stream");
        };

        let (result, ()) = tokio::join!(receive_batch(&mut connection, 2, &folder, false), send);
        let error = result
            .expect_err("early Done must fail the batch")
            .to_string();
        assert!(
            error.contains("Batch ended early after 1 of 2 files"),
            "{error}"
        );
        assert_no_partial_files(&directory);

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn batch_rejects_unexpected_message_kind() {
        let directory = test_directory("batch-wrong-kind");
        std::fs::create_dir_all(&directory).expect("create test directory");
        let folder = directory.to_string_lossy().into_owned();

        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);

        let send = async {
            write_frame(
                &mut client,
                &Message::Text {
                    text: "not a file".into(),
                    id: None,
                    reply_to: None,
                    reply_preview: None,
                    sent_at: None,
                },
            )
            .await;
            client.shutdown().await.expect("close client stream");
        };

        let (result, ()) = tokio::join!(receive_batch(&mut connection, 1, &folder, false), send);
        let error = result
            .expect_err("a text frame is not a batch item")
            .to_string();
        assert!(
            error.contains("Unexpected text message in batch"),
            "{error}"
        );

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn batch_requires_a_done_terminator() {
        let directory = test_directory("batch-no-done");
        std::fs::create_dir_all(&directory).expect("create test directory");
        let folder = directory.to_string_lossy().into_owned();

        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);

        let send = async {
            write_frame(
                &mut client,
                &Message::File {
                    name: "one.txt".into(),
                    size: 1,
                },
            )
            .await;
            client.write_all(b"x").await.expect("write body");
            // Wrong terminator.
            write_frame(
                &mut client,
                &Message::Text {
                    text: "bye".into(),
                    id: None,
                    reply_to: None,
                    reply_preview: None,
                    sent_at: None,
                },
            )
            .await;
            client.shutdown().await.expect("close client stream");
        };

        let (result, ()) = tokio::join!(receive_batch(&mut connection, 1, &folder, false), send);
        let error = result.expect_err("batch must end with Done").to_string();
        assert!(error.contains("Expected batch completion"), "{error}");

        std::fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[test]
    fn stall_detector_requires_minimum_progress_in_every_window() {
        use super::{FILE_PROGRESS_WINDOW, MIN_FILE_BYTES_PER_WINDOW, StallDetector};
        let start = tokio::time::Instant::now();
        let second = std::time::Duration::from_secs(1);

        // A steady stream at exactly the minimum rate is never dropped.
        let mut steady = StallDetector::new(start);
        let mut now = start;
        for _ in 0..10 {
            assert_eq!(steady.deadline(), now + FILE_PROGRESS_WINDOW);
            steady.add(MIN_FILE_BYTES_PER_WINDOW);
            assert!(steady.check(now + second).is_ok(), "mid-window");
            now += FILE_PROGRESS_WINDOW;
            assert!(steady.check(now).is_ok(), "window met its minimum");
        }

        // One byte just inside every window: a read timeout never fires.
        let drip_every = FILE_PROGRESS_WINDOW - second;
        let mut drip = StallDetector::new(start);
        drip.add(1);
        assert!(drip.check(start + drip_every).is_ok());
        drip.add(1);
        let error = drip.check(start + drip_every * 2).unwrap_err().to_string();
        assert!(error.contains("stalled"), "{error}");

        // Silence: the window ends with nothing received.
        let mut silent = StallDetector::new(start);
        assert!(silent.check(start + FILE_PROGRESS_WINDOW).is_err());

        // A burst does not buy silence in the following window.
        let mut burst = StallDetector::new(start);
        burst.add(MIN_FILE_BYTES_PER_WINDOW * 1000);
        assert!(burst.check(start + FILE_PROGRESS_WINDOW).is_ok());
        assert!(burst.check(start + FILE_PROGRESS_WINDOW * 2).is_err());
    }

    #[test]
    fn a_pause_of_most_of_a_minute_in_a_file_body_is_survived() {
        use super::{MIN_FILE_BYTES_PER_WINDOW, StallDetector};
        let start = tokio::time::Instant::now();
        let second = std::time::Duration::from_secs(1);

        // A Wi-Fi drop that TCP rides out, or a sender whose disk read blocks
        // (a cloud file downloading): 45 s of silence that starts just
        // before a window closes. LanDrop 2.0.1 allowed 120 s of silence.
        let mut pause = StallDetector::new(start);
        pause.add(MIN_FILE_BYTES_PER_WINDOW);
        let resumed = start + second * (29 + 45);
        // The receive loop closes every window that ends during the silence.
        while pause.deadline() <= resumed {
            let at = pause.deadline();
            assert!(pause.check(at).is_ok(), "dropped {:?} in", at - start);
        }
        pause.add(MIN_FILE_BYTES_PER_WINDOW);
        assert!(pause.check(resumed).is_ok());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn silent_file_body_is_dropped_after_one_progress_window() {
        let directory = test_directory("stall-silent");
        std::fs::create_dir_all(&directory).unwrap();
        let folder = directory.to_string_lossy().into_owned();
        // The sender announces a file, keeps the socket open and sends nothing.
        let (_client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);

        tokio::time::pause();
        let started = tokio::time::Instant::now();
        let error = receive_file(&mut connection, "big.bin", 8 << 20, &folder, false, None)
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("stalled"), "{error}");
        assert_within_a_tick(started.elapsed(), super::FILE_PROGRESS_WINDOW);
        assert_no_partial_files(&directory);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn dripping_file_body_is_dropped() {
        let directory = test_directory("stall-drip");
        std::fs::create_dir_all(&directory).unwrap();
        let folder = directory.to_string_lossy().into_owned();
        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);

        tokio::time::pause();
        // One byte every 20 s: never idle for the old 120 s read timeout.
        let drip = async {
            for _ in 0..12 {
                if client.write_all(&[0]).await.is_err() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_secs(20)).await;
            }
        };
        let receive = receive_file(&mut connection, "drip.bin", 8 << 20, &folder, false, None);
        let (result, ()) = tokio::join!(receive, drip);
        let error = result.unwrap_err().to_string();
        assert!(error.contains("stalled"), "{error}");
        assert_no_partial_files(&directory);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn dropping_a_receive_in_flight_removes_its_part_file() {
        let directory = test_directory("drop-part");
        std::fs::create_dir_all(&directory).unwrap();
        let folder = directory.to_string_lossy().into_owned();
        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);
        client.write_all(&[7u8; 4096]).await.unwrap();
        {
            let receive = receive_file(
                &mut connection,
                "album/movie.mkv",
                8 << 20,
                &folder,
                false,
                None,
            );
            tokio::pin!(receive);
            let mut started = false;
            for _ in 0..400 {
                tokio::select! {
                    biased;
                    result = &mut receive => panic!("receive ended early: {result:?}"),
                    () = tokio::time::sleep(std::time::Duration::from_millis(5)) => {}
                }
                if !part_files_in(&directory).is_empty()
                    || !part_files_in(&directory.join("album")).is_empty()
                {
                    started = true;
                    break;
                }
            }
            assert!(started, "the receive never created its part file");
            // Part files live in the receive root, where the startup sweep looks,
            // not in a nested folder of the transfer.
            assert_eq!(part_files_in(&directory).len(), 1);
            assert!(part_files_in(&directory.join("album")).is_empty());
            // Dropped here: the app quits, or the session is cancelled.
        }
        assert!(
            eventually(|| part_files_in(&directory).is_empty()).await,
            "an abandoned receive left its part file behind"
        );
        assert!(!directory.join("album").join("movie.mkv").exists());
        std::fs::remove_dir_all(directory).unwrap();
    }

    /// Send one batch of `(name, body)` files and receive it with a voice folder.
    async fn receive_voice_batch(
        files: &[(&str, &[u8])],
        downloads: &std::path::Path,
        voice: &std::path::Path,
    ) -> super::ReceivedFiles {
        use crate::session::progress::{ProgressSink, ReceiveProgress};
        let (mut client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);
        let count = u32::try_from(files.len()).unwrap();
        let send = async {
            for (name, body) in files {
                write_frame(
                    &mut client,
                    &Message::File {
                        name: (*name).into(),
                        size: body.len() as u64,
                    },
                )
                .await;
                client.write_all(body).await.unwrap();
            }
            write_frame(&mut client, &Message::Done).await;
        };
        let mut received = super::ReceivedFiles::default();
        let mut progress = ReceiveProgress::new(ProgressSink::default(), count);
        let folder = downloads.to_string_lossy().into_owned();
        let receive = super::receive_batch_into(
            &mut connection,
            count,
            super::BatchTarget {
                folder: &folder,
                sort_by_date: true,
                voice_folder: Some(voice),
            },
            &mut progress,
            &mut received,
        );
        let (result, ()) = tokio::join!(receive, send);
        result.unwrap();
        received
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_voice_batch_stores_its_audio_file_in_the_voice_folder() {
        let directory = test_directory("voice-batch");
        let downloads = directory.join("Downloads");
        let voice = directory.join("voice");
        let received =
            receive_voice_batch(&[("voice-note-1.m4a", b"aac bytes")], &downloads, &voice).await;
        assert!(received.is_voice());
        let (name, path, size) = &received.listed()[0];
        assert_eq!((name.as_str(), *size), ("voice-note-1.m4a", 9));
        let path = PathBuf::from(path);
        assert_eq!(
            path.parent()
                .map(std::fs::canonicalize)
                .transpose()
                .unwrap(),
            Some(std::fs::canonicalize(&voice).unwrap())
        );
        let stored = path.file_name().unwrap().to_string_lossy().into_owned();
        assert!(stored.starts_with("voice-note-") && stored.ends_with(".m4a"));
        assert_eq!(std::fs::read(&path).unwrap(), b"aac bytes");
        assert!(!downloads.exists(), "nothing went to the receive folder");
        assert_no_partial_files(&voice);

        // The same file again: a new name, nothing is overwritten.
        let again =
            receive_voice_batch(&[("voice-note-1.m4a", b"second")], &downloads, &voice).await;
        assert_ne!(again.listed()[0].1, received.listed()[0].1);
        assert_eq!(std::fs::read(&path).unwrap(), b"aac bytes");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_voice_batch_that_does_not_qualify_is_received_as_ordinary_files() {
        let directory = test_directory("voice-ordinary");
        let downloads = directory.join("Downloads");
        let voice = directory.join("voice");
        for files in [
            // Not audio.
            &[("notes.txt", b"text".as_slice())][..],
            // Inside a folder.
            &[("album/track.mp3", b"mp3".as_slice())][..],
            // More than one file.
            &[("a.m4a", b"a".as_slice()), ("b.m4a", b"b".as_slice())][..],
        ] {
            let received = receive_voice_batch(files, &downloads, &voice).await;
            assert!(!received.is_voice(), "{files:?}");
            for (_, path, _) in received.listed() {
                assert!(
                    std::fs::canonicalize(path)
                        .unwrap()
                        .starts_with(std::fs::canonicalize(&downloads).unwrap()),
                    "{path}"
                );
            }
        }
        assert!(!voice.exists(), "nothing went to the voice folder");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn received_file_lists_are_capped_but_counted_in_full() {
        let mut files = super::ReceivedFiles::default();
        assert!(files.is_empty());
        for index in 0..super::MAX_EVENT_FILES + 50 {
            files.push(format!("f{index}"), format!("/tmp/f{index}"), 1);
        }
        assert_eq!(files.listed().len(), super::MAX_EVENT_FILES);
        assert_eq!(files.listed()[0].0, "f0");
        assert_eq!(files.total() as usize, super::MAX_EVENT_FILES + 50);
        assert!(!files.is_empty());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_receive_folder_that_cannot_be_used_is_a_storage_error() {
        let directory = test_directory("storage-error");
        std::fs::create_dir_all(&directory).unwrap();
        // The configured folder lies below a regular file.
        let blocker = directory.join("not-a-folder");
        std::fs::write(&blocker, b"x").unwrap();
        let folder = blocker.join("inbox").to_string_lossy().into_owned();
        let (_client, server) = tcp_pair().await;
        let mut connection = Connection::from_stream(server);

        let error = receive_file(&mut connection, "a.txt", 1, &folder, false, None)
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::Storage(_)), "{error:?}");
        let text = error.to_string();
        assert!(
            text.starts_with("Failed to create receive directory"),
            "{text}"
        );
        // The local log names the folder; the sender only gets a category.
        assert!(text.contains("not-a-folder"), "{text}");
        assert_eq!(nack_reason(&error), "could not write file");
        std::fs::remove_dir_all(directory).unwrap();
    }
}
