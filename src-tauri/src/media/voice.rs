//! Voice notes the app keeps: recorded on this device (`save_voice_note`) or
//! received as one, each a file of its own in the app data `voice/` folder,
//! never in Downloads or a per-device receive folder. They are app-owned
//! copies: `store::delete_history_copies` removes one when the last message
//! that shows it goes, and `sweep_unshown` at startup removes those no message
//! ever came to show (a recording left in a draft when the app quit).

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::scope::is_audio_name;
use crate::error::AppError;

/// The folder's name under the app data directory.
const VOICE_DIR: &str = "voice";

/// How every name in the folder starts (`voice_note_name`).
const VOICE_NOTE_PREFIX: &str = "voice-note-";

/// Largest voice note kept as one, recorded or received. Fifteen minutes of
/// AAC at 64 kbit/s is about 7 MB; a larger audio file is an ordinary file.
pub(crate) const MAX_VOICE_NOTE_BYTES: u64 = 32 * 1024 * 1024;

/// Names tried before a save gives up; each is new and random.
const NAME_ATTEMPTS: usize = 4;

/// The voice-note folder. On Android it is under `files/`, which the
/// FileProvider (`res/xml/file_paths.xml`, `voice`) and the file helper's
/// attachment roots expose for Open and Save.
pub(crate) fn voice_directory(data_dir: &Path) -> PathBuf {
    #[cfg(target_os = "android")]
    let data_dir = &data_dir.join("files");
    data_dir.join(VOICE_DIR)
}

/// File extension for a recording, by the recorder's MIME type: AAC in MP4,
/// Opus in WebM or Ogg. Opus in WebM is saved as `weba`, because every
/// released LanDrop treats `webm` as video.
pub(crate) fn recording_extension(mime: &str) -> Result<&'static str, AppError> {
    let essence = mime
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    match essence.as_str() {
        "audio/mp4" | "audio/x-m4a" | "audio/m4a" => Ok("m4a"),
        "audio/webm" => Ok("weba"),
        "audio/ogg" => Ok("ogg"),
        "" => Err(AppError::invalid_input("The recording has no media type")),
        other => Err(AppError::unsupported(format!(
            "Unsupported voice note type: {other}"
        ))),
    }
}

/// A new name for a voice note: readable and sortable by the moment it was
/// made, with a random part so that two never meet. `extension` is one of
/// the audio extensions.
pub(crate) fn voice_note_name(extension: &str) -> String {
    let random: String = uuid::Uuid::new_v4()
        .simple()
        .to_string()
        .chars()
        .take(8)
        .collect();
    format!(
        "{VOICE_NOTE_PREFIX}{}-{random}.{extension}",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    )
}

/// Delete the voice notes in `directory` that no message shows and that were
/// made before `made_before` (this run of the app). Drafts are not saved, so
/// a recording kept as a draft when the app quit is shown by nothing and
/// reachable by nothing. Only the folder's own files are considered: regular
/// files directly inside it with a voice-note name and an audio extension
/// (part files and anything else stay). `is_shown` says whether a stored
/// message names a file; when it cannot tell it must answer true. Returns how
/// many were deleted.
pub(crate) fn sweep_unshown(
    directory: &Path,
    made_before: SystemTime,
    mut is_shown: impl FnMut(&str) -> bool,
) -> usize {
    let Ok(entries) = std::fs::read_dir(directory) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        if !name.starts_with(VOICE_NOTE_PREFIX) || !is_audio_name(name) {
            continue;
        }
        let earlier = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .is_ok_and(|modified| modified < made_before);
        if !earlier || is_shown(name) {
            continue;
        }
        match std::fs::remove_file(entry.path()) {
            Ok(()) => removed += 1,
            Err(error) => tracing::debug!(%error, "a voice note no message shows was not deleted"),
        }
    }
    removed
}

/// The name a received file is stored under as a voice note, or `None` when
/// it does not qualify: a file of its own (not inside a folder) with an
/// audio extension and at most `MAX_VOICE_NOTE_BYTES`. The stored name is a
/// new one, so it never meets another file; the sender's name stays the
/// display name.
pub(crate) fn received_voice_name(name: &str, size: u64) -> Option<String> {
    if size > MAX_VOICE_NOTE_BYTES || name.contains(['/', '\\']) || !is_audio_name(name) {
        return None;
    }
    Some(voice_note_name(&super::lowercase_extension(Path::new(
        name,
    ))))
}

/// The size check for a recording, apart from the bytes themselves.
fn check_recording_size(len: u64) -> Result<(), AppError> {
    if len == 0 {
        return Err(AppError::invalid_input("The recording is empty"));
    }
    if len > MAX_VOICE_NOTE_BYTES {
        return Err(AppError::invalid_input("The recording is too large"));
    }
    Ok(())
}

/// Store a recording in the voice-note folder and return its path. The file
/// is durable, so a send that failed can be retried after a restart. It is
/// created new: an existing file is never overwritten.
pub(crate) async fn save_recording(
    data_dir: &Path,
    mime: &str,
    bytes: &[u8],
) -> Result<PathBuf, AppError> {
    check_recording_size(u64::try_from(bytes.len()).unwrap_or(u64::MAX))?;
    let extension = recording_extension(mime)?;
    let directory = voice_directory(data_dir);
    tokio::fs::create_dir_all(&directory).await?;
    let mut attempt = 0;
    let (path, mut file) = loop {
        let path = directory.join(voice_note_name(extension));
        match tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .await
        {
            Ok(file) => break (path, file),
            Err(error)
                if error.kind() == std::io::ErrorKind::AlreadyExists
                    && attempt + 1 < NAME_ATTEMPTS =>
            {
                attempt += 1;
            }
            Err(error) => return Err(error.into()),
        }
    };
    let written = async {
        use tokio::io::AsyncWriteExt;
        file.write_all(bytes).await?;
        file.flush().await
    }
    .await;
    if let Err(error) = written {
        drop(file);
        crate::logging::debug_on_err(
            tokio::fs::remove_file(&path).await,
            "remove a voice note that was not written in full",
        );
        return Err(error.into());
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::created_test_directory;

    #[test]
    fn recordings_are_named_by_their_type_and_never_saved_as_video() {
        assert_eq!(
            recording_extension("audio/mp4;codecs=mp4a.40.2").unwrap(),
            "m4a"
        );
        assert_eq!(recording_extension("audio/mp4").unwrap(), "m4a");
        assert_eq!(
            recording_extension("Audio/WebM; codecs=opus").unwrap(),
            "weba"
        );
        assert_eq!(recording_extension("audio/ogg;codecs=opus").unwrap(), "ogg");
        for mime in [
            "video/webm",
            "video/mp4",
            "image/png",
            "audio/wav",
            "text/plain",
        ] {
            assert!(
                matches!(recording_extension(mime), Err(AppError::Unsupported(_))),
                "{mime}"
            );
        }
        assert!(matches!(
            recording_extension(""),
            Err(AppError::InvalidInput(_))
        ));
    }

    #[test]
    fn voice_note_names_are_unique_plain_file_names_with_the_extension() {
        let first = voice_note_name("m4a");
        let second = voice_note_name("m4a");
        assert_ne!(first, second);
        assert!(first.starts_with("voice-note-"), "{first}");
        assert!(first.ends_with(".m4a"), "{first}");
        assert_eq!(Path::new(&first).components().count(), 1);
        assert!(crate::media::scope::is_audio_name(&first));
    }

    #[test]
    fn only_a_loose_audio_file_within_the_limit_is_received_as_a_voice_note() {
        let stored = received_voice_name("Voice note.M4A", 1024).unwrap();
        assert!(
            stored.starts_with("voice-note-") && stored.ends_with(".m4a"),
            "{stored}"
        );
        assert!(received_voice_name("x.weba", MAX_VOICE_NOTE_BYTES).is_some());
        assert_eq!(
            received_voice_name("x.weba", MAX_VOICE_NOTE_BYTES + 1),
            None
        );
        assert_eq!(received_voice_name("clip.webm", 10), None);
        assert_eq!(received_voice_name("notes.txt", 10), None);
        assert_eq!(received_voice_name("album/track.mp3", 10), None);
        assert_eq!(received_voice_name("album\\track.mp3", 10), None);
    }

    #[test]
    fn empty_and_oversized_recordings_are_refused() {
        assert!(check_recording_size(0).is_err());
        assert!(check_recording_size(1).is_ok());
        assert!(check_recording_size(MAX_VOICE_NOTE_BYTES).is_ok());
        let error = check_recording_size(MAX_VOICE_NOTE_BYTES + 1).unwrap_err();
        assert_eq!(error.to_string(), "The recording is too large");
    }

    fn file_made_at(path: &Path, at: SystemTime) {
        std::fs::write(path, b"audio").unwrap();
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(at)
            .unwrap();
    }

    #[test]
    fn only_earlier_voice_notes_that_no_message_shows_are_swept() {
        let directory = created_test_directory("voice-sweep");
        let started = SystemTime::now();
        let hour = std::time::Duration::from_secs(3600);
        let earlier = started - hour;

        let shown = directory.join("voice-note-20261201-101010-aaaaaaaa.m4a");
        let draft = directory.join("voice-note-20261201-101011-bbbbbbbb.weba");
        let this_run = directory.join("voice-note-20261208-121212-cccccccc.m4a");
        let not_ours = directory.join("interview.m4a");
        let part = directory.join("voice-note-20261201-101012-dddddddd.m4a.part");
        file_made_at(&shown, earlier);
        file_made_at(&draft, earlier);
        file_made_at(&this_run, started + hour);
        file_made_at(&not_ours, earlier);
        file_made_at(&part, earlier);
        let folder = directory.join("voice-note-20261201-101013-eeeeeeee.m4a");
        std::fs::create_dir(&folder).unwrap();

        let mut asked = Vec::new();
        let removed = sweep_unshown(&directory, started, |name| {
            asked.push(name.to_string());
            name == "voice-note-20261201-101010-aaaaaaaa.m4a"
        });

        assert_eq!(removed, 1);
        assert!(!draft.exists(), "a draft left at quit is swept");
        for kept in [&shown, &this_run, &not_ours, &part, &folder] {
            assert!(kept.exists(), "{}", kept.display());
        }
        // Only the folder's own, earlier notes are looked up.
        asked.sort();
        assert_eq!(
            asked,
            [
                "voice-note-20261201-101010-aaaaaaaa.m4a",
                "voice-note-20261201-101011-bbbbbbbb.weba"
            ]
        );

        // When nothing can say, everything stays.
        assert_eq!(sweep_unshown(&directory, started, |_| true), 0);
        assert_eq!(
            sweep_unshown(&directory.join("missing"), started, |_| false),
            0
        );
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn recordings_are_saved_as_new_files_in_the_voice_folder() {
        let data_dir = created_test_directory("voice-save");
        let first = save_recording(&data_dir, "audio/webm;codecs=opus", b"opus bytes")
            .await
            .unwrap();
        let second = save_recording(&data_dir, "audio/webm;codecs=opus", b"opus bytes")
            .await
            .unwrap();
        assert_ne!(first, second);
        for path in [&first, &second] {
            assert_eq!(path.parent(), Some(voice_directory(&data_dir).as_path()));
            assert_eq!(path.extension().and_then(|e| e.to_str()), Some("weba"));
            assert_eq!(std::fs::read(path).unwrap(), b"opus bytes");
        }

        // Refused before anything is written.
        assert!(save_recording(&data_dir, "video/webm", b"x").await.is_err());
        assert!(save_recording(&data_dir, "audio/mp4", b"").await.is_err());
        assert_eq!(
            std::fs::read_dir(voice_directory(&data_dir))
                .unwrap()
                .count(),
            2
        );
        std::fs::remove_dir_all(data_dir).unwrap();
    }
}
