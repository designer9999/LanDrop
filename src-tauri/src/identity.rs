use std::path::Path;
use std::time::Duration;
use uuid::Uuid;

/// Pause between attempts to read an identity file that exists but cannot be
/// read (antivirus or backup software holding it open for a moment).
const ID_READ_RETRY_DELAY: Duration = Duration::from_millis(100);
/// Attempts before an unreadable identity file is given up on for this
/// session: 5 reads, 400 ms in total, during startup.
const ID_READ_ATTEMPTS: u32 = 5;

/// Maximum alias length in bytes. The alias is broadcast as one mDNS TXT
/// string (`alias=<value>`), and a single DNS TXT string caps at 255 bytes;
/// 63 keeps the whole record comfortably small (RFC 6763 recommends short keys).
pub(crate) const MAX_ALIAS_BYTES: usize = 63;

/// Trim, strip control characters, and cap the alias at MAX_ALIAS_BYTES
/// (on a char boundary) so mDNS registration can never fail on TXT size.
pub(crate) fn sanitize_alias(raw: &str) -> String {
    let mut result = String::new();
    for ch in raw.trim().chars().filter(|ch| !ch.is_control()) {
        if result.len() + ch.len_utf8() > MAX_ALIAS_BYTES {
            break;
        }
        result.push(ch);
    }
    result.trim_end().to_string()
}

pub(crate) fn normalize_uuid(id: &str) -> Option<String> {
    uuid::Uuid::parse_str(id.trim())
        .ok()
        .map(|uuid| uuid.to_string())
}

/// The first eight characters of a device id, for log lines and fallback
/// names. An id shorter than that (never a UUID) is returned whole.
pub(crate) fn short_id(id: &str) -> &str {
    id.get(..8).unwrap_or(id)
}

#[derive(Clone)]
pub(crate) struct DeviceIdentity {
    /// Parsed at load time; `id_bytes` is therefore infallible and two devices
    /// can never silently collide on an all-zero fallback identity.
    pub(crate) id: Uuid,
    pub(crate) alias: String,
    pub(crate) device_type: String,
    /// False when `device_id.txt` could not be read or written and this id
    /// exists only for the current session.
    pub(crate) persisted: bool,
}

/// Outcome of loading the device id for this session.
struct LoadedId {
    id: Uuid,
    /// False when the id lives only in memory for this session.
    persisted: bool,
}

type FileReader<'a> = &'a mut dyn FnMut(&Path) -> std::io::Result<Vec<u8>>;

/// Read a file that may be briefly locked. `NotFound` is returned at once (it
/// is an answer, not a failure); any other error is retried a few times.
fn read_with_retry(
    path: &Path,
    read: FileReader<'_>,
    retry_delay: Duration,
) -> std::io::Result<Vec<u8>> {
    let mut attempt = 1;
    loop {
        match read(path) {
            Err(error)
                if error.kind() != std::io::ErrorKind::NotFound && attempt < ID_READ_ATTEMPTS =>
            {
                attempt += 1;
                std::thread::sleep(retry_delay);
            }
            result => return result,
        }
    }
}

/// A new id that is written to `id_file`, or kept in memory if that fails.
fn create_device_id(id_file: &Path) -> LoadedId {
    let id = Uuid::new_v4();
    let persisted = match crate::platform::paths::write_atomic(id_file, id.to_string().as_bytes()) {
        Ok(()) => true,
        Err(error) => {
            tracing::error!(
                %error,
                path = %id_file.display(),
                "could not save the device id; it lasts this session only"
            );
            false
        }
    };
    LoadedId { id, persisted }
}

/// Only a missing file (first launch) creates and persists a new id. A file
/// that exists but cannot be read is never replaced: a transient lock would
/// otherwise change the device id for good and orphan history and per-peer
/// folders. A file that exists but does not hold a UUID is kept under
/// `device_id.txt.invalid-<unix-seconds>` before a new id is written.
fn load_device_id(
    id_file: &Path,
    read: FileReader<'_>,
    retry_delay: Duration,
    now_unix_secs: u64,
) -> LoadedId {
    let bytes = match read_with_retry(id_file, read, retry_delay) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return create_device_id(id_file);
        }
        Err(error) => {
            tracing::error!(
                %error,
                path = %id_file.display(),
                "the device id file exists but cannot be read; using a temporary device id \
                 for this session and leaving the file untouched"
            );
            return LoadedId {
                id: Uuid::new_v4(),
                persisted: false,
            };
        }
    };

    let text = String::from_utf8_lossy(&bytes);
    let stored = text.trim();
    if let Ok(id) = Uuid::parse_str(stored) {
        let canonical = id.to_string();
        if canonical != text {
            // The id is valid either way; only its spelling on disk differs.
            crate::logging::debug_on_err(
                crate::platform::paths::write_atomic(id_file, canonical.as_bytes()),
                "rewrite the device id file in canonical form",
            );
        }
        return LoadedId {
            id,
            persisted: true,
        };
    }

    let file_name = id_file
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("device_id.txt");
    let backup = id_file.with_file_name(format!("{file_name}.invalid-{now_unix_secs}"));
    if let Err(error) = std::fs::rename(id_file, &backup) {
        tracing::error!(
            %error,
            path = %id_file.display(),
            "the device id file is not a valid device id and could not be set aside; \
             using a temporary device id for this session"
        );
        return LoadedId {
            id: Uuid::new_v4(),
            persisted: false,
        };
    }
    tracing::warn!(
        path = %id_file.display(),
        backup = %backup.display(),
        "the device id file was not a valid device id; it was kept as a backup and replaced"
    );
    create_device_id(id_file)
}

fn default_alias() -> String {
    let name = sanitize_alias(
        &hostname::get()
            .ok()
            .and_then(|h| h.into_string().ok())
            .unwrap_or_else(|| "My Device".to_string()),
    );
    if name.is_empty() {
        "My Device".to_string()
    } else {
        name
    }
}

/// Stored alias, or the host name. The default is written only when no usable
/// alias is stored; a file that cannot be read keeps the user's chosen name.
fn load_alias(alias_file: &Path, read: FileReader<'_>, retry_delay: Duration) -> String {
    match read_with_retry(alias_file, read, retry_delay) {
        Ok(bytes) => {
            let stored = sanitize_alias(&String::from_utf8_lossy(&bytes));
            if !stored.is_empty() {
                return stored;
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            tracing::warn!(
                %error,
                path = %alias_file.display(),
                "the device alias file cannot be read; using the host name this session"
            );
            return default_alias();
        }
    }
    let name = default_alias();
    crate::logging::warn_on_err(
        crate::platform::paths::write_atomic(alias_file, name.as_bytes()),
        "save the default device alias",
    );
    name
}

impl DeviceIdentity {
    /// Load existing identity or create a new one on first launch.
    pub(crate) fn load_or_create(data_dir: &Path) -> Self {
        let id_file = data_dir.join("device_id.txt");
        let alias_file = data_dir.join("device_alias.txt");

        // Ensure data dir exists
        crate::logging::warn_on_err(
            std::fs::create_dir_all(data_dir),
            "create the app data directory",
        );

        let now_unix_secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_secs());
        let mut read = |path: &Path| std::fs::read(path);
        let loaded = load_device_id(&id_file, &mut read, ID_READ_RETRY_DELAY, now_unix_secs);
        let alias = load_alias(&alias_file, &mut read, ID_READ_RETRY_DELAY);

        let device_type = if cfg!(target_os = "android") {
            "mobile"
        } else {
            "desktop"
        }
        .to_string();

        Self {
            id: loaded.id,
            alias,
            device_type,
            persisted: loaded.persisted,
        }
    }

    /// Return the 16 raw UUID bytes for the TCP handshake.
    pub(crate) fn id_bytes(&self) -> [u8; 16] {
        *self.id.as_bytes()
    }
}

#[cfg(test)]
mod tests {
    use super::{
        MAX_ALIAS_BYTES, load_alias, load_device_id, normalize_uuid, sanitize_alias, short_id,
    };
    use std::io::ErrorKind;
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    const NOW: u64 = 1_700_000_000;
    const STORED: &str = "550e8400-e29b-41d4-a716-446655440000";

    fn test_directory(label: &str) -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("landrop-id-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    fn load(id_file: &Path) -> super::LoadedId {
        load_device_id(
            id_file,
            &mut |path| std::fs::read(path),
            Duration::ZERO,
            NOW,
        )
    }

    fn sharing_violation() -> std::io::Error {
        std::io::Error::new(ErrorKind::PermissionDenied, "file is in use")
    }

    #[test]
    fn first_launch_creates_and_persists_an_id() {
        let directory = test_directory("first");
        let id_file = directory.join("device_id.txt");
        let first = load(&id_file);
        assert!(first.persisted);
        assert_eq!(
            std::fs::read_to_string(&id_file).unwrap(),
            first.id.to_string()
        );
        assert_eq!(
            load(&id_file).id,
            first.id,
            "the id is stable across launches"
        );
        let entries = std::fs::read_dir(&directory).unwrap().count();
        assert_eq!(
            entries, 1,
            "no staging or backup file on a clean first launch"
        );
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn transient_read_error_keeps_the_stored_id() {
        let directory = test_directory("transient");
        let id_file = directory.join("device_id.txt");
        std::fs::write(&id_file, STORED).unwrap();
        let mut failures = 2;
        let mut flaky = |path: &Path| {
            if failures > 0 {
                failures -= 1;
                return Err(sharing_violation());
            }
            std::fs::read(path)
        };
        let loaded = load_device_id(&id_file, &mut flaky, Duration::ZERO, NOW);
        assert_eq!(loaded.id.to_string(), STORED);
        assert!(loaded.persisted);
        assert_eq!(std::fs::read_to_string(&id_file).unwrap(), STORED);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn unreadable_id_file_gives_a_session_only_id_and_is_never_overwritten() {
        let directory = test_directory("unreadable");
        let id_file = directory.join("device_id.txt");
        std::fs::write(&id_file, STORED).unwrap();
        let mut attempts = 0;
        let mut locked = |_: &Path| {
            attempts += 1;
            Err(sharing_violation())
        };
        let loaded = load_device_id(&id_file, &mut locked, Duration::ZERO, NOW);
        assert!(!loaded.persisted, "the fallback id must stay in memory");
        assert!(attempts > 1, "a present but unreadable file is retried");
        assert_eq!(
            std::fs::read_to_string(&id_file).unwrap(),
            STORED,
            "the real identity must survive a read failure"
        );
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 1);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn invalid_id_file_is_preserved_before_a_new_id_is_written() {
        for garbage in ["not-a-uuid", "", "   \n"] {
            let directory = test_directory("invalid");
            let id_file = directory.join("device_id.txt");
            std::fs::write(&id_file, garbage).unwrap();
            let loaded = load(&id_file);
            assert!(loaded.persisted);
            assert_eq!(
                std::fs::read_to_string(&id_file).unwrap(),
                loaded.id.to_string()
            );
            assert_eq!(
                std::fs::read_to_string(directory.join(format!("device_id.txt.invalid-{NOW}")))
                    .unwrap(),
                garbage,
                "the unparseable file is kept for recovery"
            );
            std::fs::remove_dir_all(directory).unwrap();
        }
    }

    #[test]
    fn non_canonical_id_is_normalised_without_changing_identity() {
        let directory = test_directory("canonical");
        let id_file = directory.join("device_id.txt");
        std::fs::write(&id_file, format!("  {}\r\n", STORED.to_uppercase())).unwrap();
        let loaded = load(&id_file);
        assert_eq!(loaded.id.to_string(), STORED);
        assert!(loaded.persisted);
        assert_eq!(std::fs::read_to_string(&id_file).unwrap(), STORED);
        assert_eq!(std::fs::read_dir(&directory).unwrap().count(), 1);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn unreadable_alias_file_is_not_replaced_by_the_default_name() {
        let directory = test_directory("alias");
        let alias_file = directory.join("device_alias.txt");
        std::fs::write(&alias_file, "Studio PC").unwrap();
        let alias = load_alias(
            &alias_file,
            &mut |_: &Path| Err(sharing_violation()),
            Duration::ZERO,
        );
        assert!(!alias.is_empty(), "the session still gets a usable name");
        assert_eq!(std::fs::read_to_string(&alias_file).unwrap(), "Studio PC");

        // A transient failure followed by success returns the stored alias.
        let mut failures = 1;
        let mut flaky = |path: &Path| {
            if failures > 0 {
                failures -= 1;
                return Err(sharing_violation());
            }
            std::fs::read(path)
        };
        assert_eq!(
            load_alias(&alias_file, &mut flaky, Duration::ZERO),
            "Studio PC"
        );

        // First launch (no file) persists the default name.
        std::fs::remove_file(&alias_file).unwrap();
        let created = load_alias(&alias_file, &mut |path| std::fs::read(path), Duration::ZERO);
        assert_eq!(std::fs::read_to_string(&alias_file).unwrap(), created);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn sanitizes_and_caps_alias() {
        assert_eq!(sanitize_alias("  My\tPC\n "), "MyPC");
        assert_eq!(sanitize_alias(""), "");
        let long = "a".repeat(200);
        assert_eq!(sanitize_alias(&long).len(), MAX_ALIAS_BYTES);
        // Multi-byte chars are cut on a char boundary, never mid-encoding
        let emoji = "x".repeat(62) + "🦀🦀";
        let capped = sanitize_alias(&emoji);
        assert!(capped.len() <= MAX_ALIAS_BYTES);
        assert!(capped.ends_with('x'));
    }

    #[test]
    fn short_ids_never_split_a_character_or_run_past_the_end() {
        assert_eq!(short_id("550e8400-e29b-41d4-a716-446655440000"), "550e8400");
        assert_eq!(short_id("abc"), "abc");
        assert_eq!(short_id(""), "");
        // Byte 8 falls inside a character: the whole id, not a panic.
        assert_eq!(short_id("1234567é-rest"), "1234567é-rest");
    }

    #[test]
    fn normalizes_uuid_variants_to_canonical_format() {
        let canonical = "550e8400-e29b-41d4-a716-446655440000";

        assert_eq!(
            normalize_uuid("550E8400-E29B-41D4-A716-446655440000").as_deref(),
            Some(canonical)
        );
        assert_eq!(
            normalize_uuid("550E8400E29B41D4A716446655440000").as_deref(),
            Some(canonical)
        );
    }
}
