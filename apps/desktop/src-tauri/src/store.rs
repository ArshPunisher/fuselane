//! Running from the Microsoft Store (an MSIX package, packaging/msix). The
//! Store signs the package itself, so Windows trusts it from the first install,
//! and it has rules the installer doesn't: the Store delivers updates, an app
//! may not download programs to run, and a package's registry writes under
//! HKCU are private to it (browsers and Windows never see them). So in the
//! Store copy:
//!
//! - the app doesn't update itself;
//! - yt-dlp, deno and ffmpeg are never fetched, found or run, so videos from
//!   pages are off (ffmpeg serves nothing else, see `media.rs`);
//! - the browser extension's helper isn't registered;
//! - start at login (the autostart plugin writes a Run key) is refused;
//! - it shares nothing with an installer copy on the same PC: its own data folder
//!   (`fuselane_core::home`), Tauri identifier ([`identifier`], which also gives it
//!   its own web view profile), keychain service name and local API pipe.
//!
//! Everything here is off outside a package, and always off on macOS and Linux,
//! so the installer, Homebrew, the AppImage and the Flatpak behave exactly as
//! before (the model is `flatpak.rs`).
//!
//! The decisions are pure functions of one flag, so tests can inject it;
//! [`active`] reads the real one once.

use crate::service::UiError;

/// True when this process has an MSIX package identity. Always false off
/// Windows. The detection lives in `fuselane_storage::package`, where
/// `fuselane_core::home` can use it too (the Store copy has its own data folder).
pub fn active() -> bool {
    fuselane_storage::package::active()
}

/// Why the app doesn't update itself in the Store copy: the Store does.
pub fn updates_error(packaged: bool) -> Option<UiError> {
    packaged.then(|| {
        UiError::new_public(
            "update-store",
            "Updates come through the Microsoft Store.",
            Some("Open the Microsoft Store, go to Library and update Fuselane there."),
        )
    })
}

/// Why videos from pages are off in the Store copy: a Store app may not
/// download programs to run, and they need yt-dlp. The installer has them.
pub fn videos_error(packaged: bool) -> Option<UiError> {
    packaged.then(videos_message)
}

/// The refusal itself, for code that already knows it is in the Store copy.
pub fn videos_message() -> UiError {
    UiError::new_public(
        "videos-store",
        "The Microsoft Store version doesn't include videos from pages.",
        Some("The installer from fuselane.app does."),
    )
}

/// Why start at login is refused: the autostart plugin writes a Run key under
/// HKCU, which a package keeps private, so Windows would never read it. (A
/// package's own startup task needs WinRT bindings, which means a new
/// dependency: not in the first Store version.)
pub fn autostart_error(packaged: bool) -> Option<UiError> {
    packaged.then(|| {
        UiError::new_public(
            "autostart-store",
            "The Microsoft Store version can't start at login yet.",
            Some("Open Fuselane yourself, or use the installer from fuselane.app for this."),
        )
    })
}

/// Browsers read the extension's helper from HKCU keys and folders on the host.
/// A package's HKCU writes are private to it, so they would never see them: the
/// Store copy doesn't register (the window says why instead).
pub fn registers_browsers(packaged: bool) -> bool {
    !packaged
}

/// Whether yt-dlp, deno and ffmpeg may be fetched, found on the computer or
/// run. Off in the Store copy: a package may not download programs to run, and
/// one the person installed themselves is not picked up either.
pub fn runs_helpers(packaged: bool) -> bool {
    !packaged
}

/// The Tauri identifier of the Store copy, or None everywhere else (nothing is
/// renamed). The identifier names the single-instance mutex and window (so
/// launching one copy would hand over to the other), the window-state folder, the
/// notification id and, on Windows, the web view's profile folder: Tauri defaults
/// that to `%LOCALAPPDATA%\<identifier>` (`tauri` `manager/webview.rs`), so the
/// Store copy's is separate with no further setting. The rest of what the two
/// copies could share: data folder `fuselane_core::home`; keychain entries
/// `service/secrets.rs`; the local API pipe `fuselane_api::client`.
pub fn identifier(packaged: bool) -> Option<&'static str> {
    packaged.then_some("app.fuselane.store")
}

/// The line the Store copy writes to its log at start, built from the same
/// decisions the app acts on, so the package test (`packaging/windows-msix.ps1
/// -Test`) can read what this copy really does. None outside a package.
pub fn startup_line(packaged: bool) -> Option<String> {
    let state = |off: bool| if off { "off" } else { "on" };
    packaged.then(|| {
        format!(
            "running from the Microsoft Store package (self-update: {}, page videos: {}, start at login: {}, browser extension: {})",
            state(updates_error(packaged).is_some()),
            state(videos_error(packaged).is_some()),
            state(autostart_error(packaged).is_some()),
            state(!registers_browsers(packaged)),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updates_are_refused_only_in_the_store_copy() {
        assert!(updates_error(false).is_none());
        let e = updates_error(true).expect("refused");
        assert_eq!(e.code, "update-store");
        assert!(e.message.contains("Microsoft Store"));
        assert!(e.hint.is_some());
    }

    #[test]
    fn videos_are_refused_only_in_the_store_copy_and_the_installer_is_named() {
        assert!(videos_error(false).is_none());
        let e = videos_error(true).expect("refused");
        assert_eq!(e.code, "videos-store");
        assert!(e.message.contains("doesn't include videos from pages"));
        assert!(
            e.hint
                .as_deref()
                .is_some_and(|h| h.contains("fuselane.app"))
        );
    }

    #[test]
    fn start_at_login_is_refused_only_in_the_store_copy() {
        assert!(autostart_error(false).is_none());
        let e = autostart_error(true).expect("refused");
        assert_eq!(e.code, "autostart-store");
        assert!(e.hint.is_some());
    }

    #[test]
    fn browsers_and_helpers_are_left_alone_only_outside_the_store_copy() {
        assert!(registers_browsers(false));
        assert!(!registers_browsers(true));
        assert!(runs_helpers(false));
        assert!(!runs_helpers(true));
    }

    #[test]
    fn only_the_store_copy_is_renamed_apart_from_the_installer() {
        assert_eq!(identifier(false), None);
        let id = identifier(true).expect("renamed");
        // Never the identifier of the installer's copy (tauri.conf.json).
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        assert_eq!(conf["identifier"], "app.fuselane");
        assert_ne!(conf["identifier"], id);
        assert!(id.starts_with("app.fuselane."));
        // Tauri accepts only letters, digits, hyphens and periods in an identifier.
        assert!(
            id.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
        );
    }

    #[test]
    fn the_log_line_exists_only_in_a_package_and_says_everything_is_off() {
        assert_eq!(startup_line(false), None);
        let line = startup_line(true).expect("a line");
        assert!(line.starts_with("running from the Microsoft Store package"));
        for part in [
            "self-update: off",
            "page videos: off",
            "start at login: off",
            "browser extension: off",
        ] {
            assert!(line.contains(part), "{line}");
        }
    }

    #[test]
    fn a_plain_build_is_not_packaged() {
        // Tests run from cargo's target folder, never from an MSIX package.
        assert!(!active());
    }
}
