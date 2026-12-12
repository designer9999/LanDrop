//! The backend's one error type.
//!
//! A variant names what a caller can tell apart; its text is what the user
//! reads. Commands return it as it is, and it crosses the bridge as
//! `{ "code": string, "message": string }`: `code` is the stable name of the
//! variant (see [`AppError::code`]) that the frontend tells failures apart by,
//! and `message` is the display text, which the frontend shows.

/// Why a backend operation failed.
#[derive(Debug, thiserror::Error)]
pub(crate) enum AppError {
    /// The user stopped the operation, or the app is quitting. The frontend
    /// tells it apart by its code; progress events still carry this text.
    #[error("cancelled")]
    Cancelled,

    /// No route to the peer answered in time.
    #[error("Peer {peer_id} is offline or unreachable on LAN and Tailscale")]
    PeerUnreachable { peer_id: String },

    /// A local key, encrypted handshake or verification requirement failed.
    #[error("{0}")]
    Security(&'static str),

    /// A peer that advertises `ack` neither acknowledged nor refused the unit.
    /// It may or may not have arrived; a retry is merged by its id.
    #[error("Delivery was not confirmed")]
    DeliveryUnconfirmed,

    /// The text cannot fit one control frame. Refused before connecting.
    #[error("Message is too long to send. Shorten it or send it as a file.")]
    TextTooLong,

    /// The receiver refused the unit. The text is the reason it gave.
    #[error("{0}")]
    Rejected(String),

    /// The caller passed something that can never work: a malformed id, a
    /// path that does not exist, a link that may not be opened.
    #[error("{0}")]
    InvalidInput(String),

    /// The operation does not exist for this platform, install or media type.
    #[error("{0}")]
    Unsupported(String),

    /// A deadline passed, or a transfer stopped making progress.
    #[error("{0}")]
    Timeout(String),

    /// The peer broke the wire protocol, or ended the session inside a unit.
    #[error("{0}")]
    Protocol(String),

    /// A connection could not be opened, or its route is no longer valid.
    #[error("{0}")]
    Connection(String),

    /// The receive folder's volume is too full for the announced file.
    #[error("Not enough disk space. Need {needed} but only {available} available")]
    DiskFull { needed: String, available: String },

    /// This device's storage could not take a received file. The text holds
    /// local paths and OS detail: it is logged here and never sent to a peer.
    #[error("{0}")]
    Storage(String),

    /// An I/O failure reported with the operating system's own text. Wrap it
    /// with [`AppError::io`] to say what was being attempted.
    #[error(transparent)]
    Io(#[from] std::io::Error),

    /// A blocking task was cancelled or panicked.
    #[error(transparent)]
    Task(#[from] tokio::task::JoinError),

    /// The Tauri runtime refused: a path could not be resolved, the main
    /// thread is gone.
    #[error(transparent)]
    Tauri(#[from] tauri::Error),

    /// The operating system or its shell refused an integration request
    /// (file manager, firewall, notification, clipboard, opener).
    #[error("{0}")]
    Platform(String),

    /// Something inside the app that should not fail did.
    #[error("{0}")]
    Internal(String),

    /// Another error and the step it happened in: `"{context}: {source}"`.
    #[error("{context}: {source}")]
    Context {
        context: String,
        #[source]
        source: Box<AppError>,
    },
}

impl AppError {
    pub(crate) fn peer_unreachable(peer_id: &str) -> Self {
        Self::PeerUnreachable {
            peer_id: peer_id.to_string(),
        }
    }

    pub(crate) fn invalid_input(message: impl Into<String>) -> Self {
        Self::InvalidInput(message.into())
    }

    pub(crate) fn unsupported(message: impl Into<String>) -> Self {
        Self::Unsupported(message.into())
    }

    pub(crate) fn timeout(message: impl Into<String>) -> Self {
        Self::Timeout(message.into())
    }

    pub(crate) fn protocol(message: impl Into<String>) -> Self {
        Self::Protocol(message.into())
    }

    pub(crate) fn connection(message: impl Into<String>) -> Self {
        Self::Connection(message.into())
    }

    pub(crate) fn storage(message: impl Into<String>) -> Self {
        Self::Storage(message.into())
    }

    pub(crate) fn platform(message: impl Into<String>) -> Self {
        Self::Platform(message.into())
    }

    pub(crate) fn internal(message: impl Into<String>) -> Self {
        Self::Internal(message.into())
    }

    /// An I/O failure and what was being attempted: `"{context}: {source}"`.
    pub(crate) fn io(context: impl Into<String>, source: std::io::Error) -> Self {
        Self::Io(source).context(context)
    }

    /// Say which step failed, keeping this error as the source.
    pub(crate) fn context(self, context: impl Into<String>) -> Self {
        Self::Context {
            context: context.into(),
            source: Box::new(self),
        }
    }

    /// The stable code of this error, as the frontend receives it. A code is
    /// never renamed or reused; a new variant gets a new code. An error with
    /// context has the code of the error it wraps: a cancelled step is still
    /// `cancelled`, whatever it was called.
    ///
    /// | Variant | Code |
    /// | --- | --- |
    /// | `Cancelled` | `cancelled` |
    /// | `PeerUnreachable` | `peer_unreachable` |
    /// | `Security` | `security` |
    /// | `DeliveryUnconfirmed` | `delivery_unconfirmed` |
    /// | `TextTooLong` | `text_too_long` |
    /// | `Rejected` | `rejected` |
    /// | `InvalidInput` | `invalid_input` |
    /// | `Unsupported` | `unsupported` |
    /// | `Timeout` | `timeout` |
    /// | `Protocol` | `protocol` |
    /// | `Connection` | `connection` |
    /// | `DiskFull` | `disk_full` |
    /// | `Storage` | `storage` |
    /// | `Io` | `io` |
    /// | `Task` | `task` |
    /// | `Tauri` | `tauri` |
    /// | `Platform` | `platform` |
    /// | `Internal` | `internal` |
    /// | `Context` | the code of its source |
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Cancelled => "cancelled",
            Self::PeerUnreachable { .. } => "peer_unreachable",
            Self::Security(_) => "security",
            Self::DeliveryUnconfirmed => "delivery_unconfirmed",
            Self::TextTooLong => "text_too_long",
            Self::Rejected(_) => "rejected",
            Self::InvalidInput(_) => "invalid_input",
            Self::Unsupported(_) => "unsupported",
            Self::Timeout(_) => "timeout",
            Self::Protocol(_) => "protocol",
            Self::Connection(_) => "connection",
            Self::DiskFull { .. } => "disk_full",
            Self::Storage(_) => "storage",
            Self::Io(_) => "io",
            Self::Task(_) => "task",
            Self::Tauri(_) => "tauri",
            Self::Platform(_) => "platform",
            Self::Internal(_) => "internal",
            Self::Context { source, .. } => source.code(),
        }
    }
}

/// Commands reject with `{ "code": .., "message": .. }`: the stable code of
/// [`AppError::code`] and the display text.
impl serde::Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct as _;
        let mut error = serializer.serialize_struct("AppError", 2)?;
        error.serialize_field("code", self.code())?;
        error.serialize_field("message", &self.to_string())?;
        error.end()
    }
}

#[cfg(test)]
mod tests {
    use super::AppError;
    use std::error::Error as _;

    fn not_found() -> std::io::Error {
        std::io::Error::new(std::io::ErrorKind::NotFound, "no such file")
    }

    #[test]
    fn texts_the_frontend_matches_or_shows_are_fixed() {
        assert_eq!(AppError::Cancelled.to_string(), "cancelled");
        assert_eq!(
            AppError::DeliveryUnconfirmed.to_string(),
            "Delivery was not confirmed"
        );
        assert_eq!(
            AppError::TextTooLong.to_string(),
            "Message is too long to send. Shorten it or send it as a file."
        );
        assert_eq!(
            AppError::peer_unreachable("550e8400").to_string(),
            "Peer 550e8400 is offline or unreachable on LAN and Tailscale"
        );
        assert_eq!(
            AppError::DiskFull {
                needed: "4.2 GB".into(),
                available: "1.1 GB".into(),
            }
            .to_string(),
            "Not enough disk space. Need 4.2 GB but only 1.1 GB available"
        );
    }

    /// The JSON every variant crosses the bridge as. The codes are a
    /// contract with the frontend (`src/lib/platform/bridge.ts`).
    #[tokio::test]
    async fn every_variant_rejects_with_its_code_and_message() {
        let aborted = tokio::spawn(std::future::pending::<()>());
        aborted.abort();
        let join_error = aborted.await.unwrap_err();
        let join_message = join_error.to_string();

        for (error, code, message) in [
            (AppError::Cancelled, "cancelled", "cancelled".to_string()),
            (
                AppError::Security("Transfer blocked"),
                "security",
                "Transfer blocked".to_string(),
            ),
            (
                AppError::peer_unreachable("550e8400"),
                "peer_unreachable",
                "Peer 550e8400 is offline or unreachable on LAN and Tailscale".to_string(),
            ),
            (
                AppError::DeliveryUnconfirmed,
                "delivery_unconfirmed",
                "Delivery was not confirmed".to_string(),
            ),
            (
                AppError::TextTooLong,
                "text_too_long",
                "Message is too long to send. Shorten it or send it as a file.".to_string(),
            ),
            (
                AppError::Rejected("Receiver is busy".into()),
                "rejected",
                "Receiver is busy".to_string(),
            ),
            (
                AppError::invalid_input("Invalid peer id"),
                "invalid_input",
                "Invalid peer id".to_string(),
            ),
            (
                AppError::unsupported("Unsupported clipboard media type: text/html"),
                "unsupported",
                "Unsupported clipboard media type: text/html".to_string(),
            ),
            (
                AppError::timeout("Timed out"),
                "timeout",
                "Timed out".to_string(),
            ),
            (
                AppError::protocol("Bad frame"),
                "protocol",
                "Bad frame".to_string(),
            ),
            (
                AppError::connection("Connection refused"),
                "connection",
                "Connection refused".to_string(),
            ),
            (
                AppError::DiskFull {
                    needed: "4.2 GB".into(),
                    available: "1.1 GB".into(),
                },
                "disk_full",
                "Not enough disk space. Need 4.2 GB but only 1.1 GB available".to_string(),
            ),
            (
                AppError::storage("Message history could not be opened: locked"),
                "storage",
                "Message history could not be opened: locked".to_string(),
            ),
            (
                AppError::from(not_found()),
                "io",
                "no such file".to_string(),
            ),
            (AppError::Task(join_error), "task", join_message),
            (
                AppError::Tauri(tauri::Error::UnknownPath),
                "tauri",
                "unknown path".to_string(),
            ),
            (
                AppError::platform("Explorer refused"),
                "platform",
                "Explorer refused".to_string(),
            ),
            (
                AppError::internal("Lock poisoned"),
                "internal",
                "Lock poisoned".to_string(),
            ),
            (
                AppError::io("Failed to open report.pdf", not_found()),
                "io",
                "Failed to open report.pdf: no such file".to_string(),
            ),
            (
                AppError::Cancelled.context("Batch send"),
                "cancelled",
                "Batch send: cancelled".to_string(),
            ),
        ] {
            assert_eq!(error.code(), code, "{error:?}");
            assert_eq!(
                serde_json::to_value(&error).unwrap(),
                serde_json::json!({ "code": code, "message": message })
            );
        }
    }

    #[test]
    fn message_only_variants_display_exactly_their_message() {
        let message = "Timed out sending the chat event";
        for error in [
            AppError::Rejected(message.into()),
            AppError::invalid_input(message),
            AppError::unsupported(message),
            AppError::timeout(message),
            AppError::protocol(message),
            AppError::connection(message),
            AppError::storage(message),
            AppError::platform(message),
            AppError::internal(message),
        ] {
            assert_eq!(error.to_string(), message, "{error:?}");
        }
    }

    #[test]
    fn context_prefixes_the_message_and_keeps_the_cause() {
        // A bare I/O error reads as the operating system worded it.
        assert_eq!(AppError::from(not_found()).to_string(), "no such file");

        let error = AppError::io("Failed to read peer identity", not_found());
        assert_eq!(
            error.to_string(),
            "Failed to read peer identity: no such file"
        );
        let cause = error.source().expect("the I/O error is the source");
        assert_eq!(cause.to_string(), "no such file");

        let nested = AppError::protocol("Batch ended early after 1 of 2 files")
            .context("Batch receive error");
        assert_eq!(
            nested.to_string(),
            "Batch receive error: Batch ended early after 1 of 2 files"
        );
        assert!(matches!(
            nested,
            AppError::Context { source, .. } if matches!(*source, AppError::Protocol(_))
        ));
    }
}
