//! Where Fuselane keeps its download list. The CLI and the desktop app share it, so a
//! download started in one can be resumed in the other.

use std::path::PathBuf;

use crate::{Store, StoreError};

/// The list's file name inside the home folder.
pub const DB_FILE: &str = "jobs.db";

/// Why the shared list couldn't be opened. Typed, so the desktop app can tell a
/// list from a newer Fuselane (offer the update) from a folder or disk problem
/// without matching on the words. The messages are the ones the CLI always printed.
#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    /// The OS has no app-data folder (no home folder, a broken environment).
    #[error("{0}")]
    NoHome(String),
    /// The home folder couldn't be created.
    #[error("couldn't create {}: {source}", dir.display())]
    Folder {
        dir: PathBuf,
        source: std::io::Error,
    },
    /// The list itself: newer, busy, unreadable, a full disk…
    #[error("couldn't open the download list: {0}")]
    Store(#[from] StoreError),
}

impl OpenError {
    /// `(found, known)` schema versions when the list was written by a newer
    /// Fuselane: the person needs the update, and nothing is wrong with the list.
    pub fn newer(&self) -> Option<(i64, i64)> {
        match self {
            OpenError::Store(StoreError::TooNew { found, known }) => Some((*found, *known)),
            _ => None,
        }
    }
}

/// The app-data folder's name for a build. Debug builds (`tauri dev`, `cargo run`,
/// test binaries) get their own, so a work-in-progress schema can never migrate
/// the list a person's installed Fuselane uses.
///
/// The Microsoft Store copy (`packaged`, an MSIX package) gets a folder the
/// installer never creates. A package opens an existing `%APPDATA%\Fuselane`
/// from the installer's copy and edits its files in place, but keeps the files
/// it creates (the lock, `jobs.db-wal`, `-shm`) in its own private folder: two
/// copies on one `jobs.db` would each hold their own lock and write-ahead log,
/// and neither could see the other. Packages exist on Windows only.
fn folder_name(debug: bool, packaged: bool) -> &'static str {
    if cfg!(target_os = "macos") {
        if debug {
            "app.fuselane.dev"
        } else {
            "app.fuselane"
        }
    } else if cfg!(windows) {
        windows_folder(debug, packaged)
    } else if debug {
        "fuselane-dev"
    } else {
        "fuselane"
    }
}

/// The Windows folder names, on their own so every row is tested on any OS.
fn windows_folder(debug: bool, packaged: bool) -> &'static str {
    match (debug, packaged) {
        (false, false) => "Fuselane",
        (true, false) => "Fuselane Dev",
        (false, true) => "Fuselane Store",
        (true, true) => "Fuselane Store Dev",
    }
}

/// `FUSELANE_HOME` if set, else the OS app-data folder (a separate one for
/// debug builds and for the Microsoft Store package, see `folder_name`).
pub fn home() -> Result<PathBuf, String> {
    home_from(
        std::env::var_os("FUSELANE_HOME"),
        dirs::data_dir(),
        cfg!(debug_assertions),
        fuselane_storage::package::active(),
    )
}

/// The decision of [`home`] with its inputs given, so tests can try every case:
/// `FUSELANE_HOME` always wins, even in a package.
fn home_from(
    env_home: Option<std::ffi::OsString>,
    data_dir: Option<PathBuf>,
    debug: bool,
    packaged: bool,
) -> Result<PathBuf, String> {
    if let Some(h) = env_home {
        return Ok(PathBuf::from(h));
    }
    let base = data_dir.ok_or("couldn't find the app-data folder")?;
    Ok(base.join(folder_name(debug, packaged)))
}

/// Opens the shared list, creating its folder. A damaged list is moved aside and a
/// fresh one started; `Store::recovered_from` says where the old file went.
pub fn open_default() -> Result<Store, OpenError> {
    let dir = home().map_err(OpenError::NoHome)?;
    std::fs::create_dir_all(&dir).map_err(|source| OpenError::Folder {
        dir: dir.clone(),
        source,
    })?;
    Ok(Store::open(&dir.join(DB_FILE))?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_builds_never_share_the_release_folder() {
        let release = folder_name(false, false);
        let debug = folder_name(true, false);
        assert_ne!(release, debug);
        if cfg!(target_os = "macos") {
            assert_eq!((release, debug), ("app.fuselane", "app.fuselane.dev"));
        } else if cfg!(windows) {
            assert_eq!((release, debug), ("Fuselane", "Fuselane Dev"));
        } else {
            assert_eq!((release, debug), ("fuselane", "fuselane-dev"));
        }
    }

    /// The Store copy must never open the installer's `%APPDATA%\Fuselane`: a package
    /// edits its existing files in place but keeps its lock and write-ahead log in a
    /// private folder, so two copies on one `jobs.db` would damage the list.
    #[test]
    fn the_store_copy_never_shares_a_folder_with_the_installers_copy() {
        let names = [
            windows_folder(false, false),
            windows_folder(true, false),
            windows_folder(false, true),
            windows_folder(true, true),
        ];
        assert_eq!(
            names,
            [
                "Fuselane",
                "Fuselane Dev",
                "Fuselane Store",
                "Fuselane Store Dev"
            ]
        );
        // All four are different, so a debug Store build can't share one either.
        let distinct: std::collections::HashSet<_> = names.iter().collect();
        assert_eq!(distinct.len(), 4);
        // Where packages exist, `folder_name` uses them; elsewhere "packaged" can't happen.
        if cfg!(windows) {
            assert_ne!(folder_name(false, true), folder_name(false, false));
            assert_ne!(folder_name(true, true), folder_name(true, false));
        } else {
            assert_eq!(folder_name(false, true), folder_name(false, false));
        }
    }

    #[test]
    fn fuselane_home_wins_everywhere_and_the_package_only_changes_the_default() {
        let base = || Some(PathBuf::from("/data"));
        let set = || Some(std::ffi::OsString::from("/custom"));
        for packaged in [false, true] {
            assert_eq!(
                home_from(set(), base(), false, packaged),
                Ok(PathBuf::from("/custom"))
            );
        }
        assert_eq!(
            home_from(None, base(), false, false),
            Ok(PathBuf::from("/data").join(folder_name(false, false)))
        );
        assert_eq!(
            home_from(None, base(), false, true),
            Ok(PathBuf::from("/data").join(folder_name(false, true)))
        );
        assert!(home_from(None, None, false, true).is_err());
    }

    #[test]
    fn a_newer_list_is_told_apart_from_other_problems() {
        let newer = OpenError::Store(StoreError::TooNew {
            found: 15,
            known: 13,
        });
        assert_eq!(newer.newer(), Some((15, 13)));
        // The CLI's words are unchanged.
        assert_eq!(
            newer.to_string(),
            "couldn't open the download list: the database was made by a newer Fuselane (schema v15, this build knows v13)"
        );
        let folder = OpenError::Folder {
            dir: PathBuf::from("/x"),
            source: std::io::Error::from(std::io::ErrorKind::PermissionDenied),
        };
        assert_eq!(folder.newer(), None);
        assert!(folder.to_string().starts_with("couldn't create /x: "));
        assert_eq!(OpenError::NoHome("no".into()).newer(), None);
        assert_eq!(OpenError::Store(StoreError::NotFound(1)).newer(), None);
    }

    #[test]
    fn a_newer_list_on_disk_comes_back_typed_and_untouched() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join(DB_FILE);
        {
            let c = rusqlite::Connection::open(&p).unwrap();
            c.pragma_update(None, "user_version", 99).unwrap();
        }
        let before = std::fs::read(&p).unwrap();
        let e = Store::open(&p)
            .map(drop)
            .map_err(OpenError::from)
            .unwrap_err();
        assert_eq!(e.newer().map(|(found, _)| found), Some(99));
        assert_eq!(
            std::fs::read(&p).unwrap(),
            before,
            "the list is never changed"
        );
    }
}
