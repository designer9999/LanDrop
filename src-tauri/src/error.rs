//! The backend's one error type.
//!
//! A variant names what a caller can tell apart; its text is what the user
//! reads. Commands return it as it is: it serialises as its display string, so
//! the frontend receives the same plain message it always did.

/// Why a backend operation failed.
#[derive(Debug, thiserror::Error)]
pub(crate) enum AppError {
    /// The user stopped the operation, or the app is quitting. The frontend
    /// compares against this exact text.
    #[error("cancelled")]
    Cancelled,

    /// No route to the peer answered in time.
    #[error("Peer {peer_id} is offline or unreachable on LAN and Tailscale")]
    PeerUnreachable { peer_id: String },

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
}

/// Commands reject with the message alone, as they did when errors were
/// strings.
impl serde::Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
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

    #[test]
    fn commands_reject_with_the_message_as_a_plain_string() {
        for (error, message) in [
            (AppError::Cancelled, "cancelled"),
            (
                AppError::unsupported("Unsupported clipboard media type: text/html"),
                "Unsupported clipboard media type: text/html",
            ),
            (
                AppError::io("Failed to open report.pdf", not_found()),
                "Failed to open report.pdf: no such file",
            ),
        ] {
            assert_eq!(
                serde_json::to_value(&error).unwrap(),
                serde_json::Value::String(message.to_string())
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
