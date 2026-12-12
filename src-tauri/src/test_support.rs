//! Fixtures shared by the loopback tests of the wire, session and receive
//! modules.

use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};

use crate::events::{LogLevel, TransferProgress};
use crate::session::outbound::UnitMeta;
use crate::session::progress::TransferEvents;
use crate::wire::frame::Message;

/// Two installations with independent on-disk keys. Session tests use
/// the production encrypted transport on loopback, including first use.
pub(crate) struct TestDevice {
    pub(crate) dir: PathBuf,
    pub(crate) id: uuid::Uuid,
    pub(crate) security: std::sync::Arc<crate::wire::secure::Security>,
}

impl TestDevice {
    pub(crate) fn new(id: uuid::Uuid) -> Self {
        let dir = created_test_directory("encrypted");
        let security = crate::wire::secure::Security::open(&dir, id).unwrap();
        Self { dir, id, security }
    }

    pub(crate) fn pair() -> (Self, Self) {
        (
            Self::new(uuid::Uuid::from_bytes([1; 16])),
            Self::new(uuid::Uuid::from_bytes([2; 16])),
        )
    }

    pub(crate) async fn receive(&self, stream: TcpStream) -> crate::wire::conn::Connection {
        let crate::wire::secure::Incoming::Transfer(connection, _) =
            self.security.accept(stream).await.unwrap()
        else {
            panic!("expected transfer")
        };
        connection
    }
}

impl Drop for TestDevice {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub(crate) async fn tcp_pair() -> (TcpStream, TcpStream) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .expect("bind loopback listener");
    let address = listener.local_addr().expect("read listener address");
    let (client, accepted) = tokio::join!(TcpStream::connect(address), listener.accept());
    (
        client.expect("connect loopback client"),
        accepted.expect("accept loopback client").0,
    )
}

/// A new, empty directory under the system temp directory.
pub(crate) fn created_test_directory(label: &str) -> PathBuf {
    let directory =
        std::env::temp_dir().join(format!("landrop-fs-{label}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).unwrap();
    directory
}

pub(crate) fn test_directory(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!("landrop-transfer-{label}-{}", uuid::Uuid::new_v4()))
}

/// Write one length-prefixed control frame from the test client side.
pub(crate) async fn write_frame(client: &mut TcpStream, msg: &Message) {
    let json = serde_json::to_vec(msg).expect("encode test frame");
    let len = u32::try_from(json.len()).expect("frame length fits u32");
    client
        .write_all(&len.to_be_bytes())
        .await
        .expect("write frame length");
    client.write_all(&json).await.expect("write frame payload");
}

pub(crate) fn assert_no_partial_files(directory: &Path) {
    let has_partial = std::fs::read_dir(directory)
        .expect("read test directory")
        .filter_map(Result::ok)
        .any(|entry| entry.file_name().to_string_lossy().ends_with(".part"));
    assert!(!has_partial, "partial receive file was not cleaned up");
}

pub(crate) fn part_files_in(directory: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(directory)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .filter(|path| path.to_string_lossy().ends_with(".part"))
                .collect()
        })
        .unwrap_or_default()
}

/// The paused clock fires timers on a 1 ms wheel, so "exactly at the
/// timeout" means within a few ticks after it, never before.
pub(crate) fn assert_within_a_tick(elapsed: std::time::Duration, expected: std::time::Duration) {
    let slack = std::time::Duration::from_millis(10);
    assert!(
        elapsed >= expected && elapsed <= expected + slack,
        "expected {expected:?}, took {elapsed:?}"
    );
}

/// Poll (in real time) until `ready` holds, for at most two seconds.
pub(crate) async fn eventually(mut ready: impl FnMut() -> bool) -> bool {
    for _ in 0..400 {
        if ready() {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    ready()
}

pub(crate) fn v2_meta(id: &str) -> UnitMeta {
    UnitMeta {
        id: Some(id.into()),
        reply_to: Some("earlier".into()),
        reply_preview: Some("the earlier message".into()),
        voice: None,
    }
}

pub(crate) fn text_frame(text: &str) -> Message {
    Message::Text {
        text: text.into(),
        id: None,
        reply_to: None,
        reply_preview: None,
        sent_at: None,
    }
}

/// Records `lan_transfer_progress` events as the JSON the webview receives.
#[derive(Default)]
pub(crate) struct RecordedProgress(std::sync::Mutex<Vec<serde_json::Value>>);

impl RecordedProgress {
    pub(crate) fn events(&self) -> Vec<serde_json::Value> {
        self.0.lock().unwrap().clone()
    }

    pub(crate) fn phases(&self) -> Vec<String> {
        self.events()
            .iter()
            .map(|event| event["phase"].as_str().unwrap().to_string())
            .collect()
    }
}

impl TransferEvents for RecordedProgress {
    fn transfer_progress(&self, progress: &TransferProgress<'_>) {
        self.0
            .lock()
            .unwrap()
            .push(serde_json::to_value(progress).unwrap());
    }

    fn log(&self, _level: LogLevel, _text: &str) {}

    #[cfg(target_os = "android")]
    fn app(&self) -> Option<&tauri::AppHandle> {
        None
    }
}
