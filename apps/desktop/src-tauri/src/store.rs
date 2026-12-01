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
//!   (`fuselane_core::home`), identifier and web view profile ([`apart`]), keychain
//!   service name and local API pipe.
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

/// What a package and the installer's copy would otherwise share on one PC, if both
/// are installed: the Tauri identifier names the single-instance mutex and window
/// (so launching one would hand over to the other), the window-state folder and
/// the notification id; the web view's profile folder is `%LOCALAPPDATA%\<exe name>`
/// for both (`fuselane-desktop.exe`), a package reads an existing one from the real
/// `%LOCALAPPDATA%` and edits it in place. The Store copy gets its own of each
/// (`main`'s `apart_from_installer`). Data folder: `fuselane_core::home`; keychain
/// entries: `service/secrets.rs`; the local API pipe: `fuselane_api::client`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Apart {
    /// Replaces the Tauri identifier (`app.fuselane`).
    pub identifier: &'static str,
    /// The web view's profile folder, relative: Tauri puts it under
    /// `%LOCALAPPDATA%\<window label>\`, which the installer's copy never uses.
    pub webview_dir: &'static str,
}

/// The Store copy's own identity, or None everywhere else (nothing is renamed).
pub fn apart(packaged: bool) -> Option<Apart> {
    packaged.then_some(Apart {
        identifier: "app.fuselane.store",
        webview_dir: "store-webview",
    })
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
        assert_eq!(apart(false), None);
        let a = apart(true).expect("renamed");
        // Never the identifier of the installer's copy (tauri.conf.json).
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        assert_eq!(conf["identifier"], "app.fuselane");
        assert_ne!(conf["identifier"], a.identifier);
        assert!(a.identifier.starts_with("app.fuselane."));
        // A relative, safe folder name: Tauri refuses anything else.
        assert!(!a.webview_dir.is_empty());
        assert!(!a.webview_dir.contains(['/', '\\', ':', '.']));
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
