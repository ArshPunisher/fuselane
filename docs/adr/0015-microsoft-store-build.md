# 0015. A Microsoft Store build (MSIX) without videos from pages

- Status: Accepted
- Date: 2026-12-01

## Context

The Windows installer is unsigned (ADR 0009 dropped SignPath: the publisher people see must be our own). Windows shows SmartScreen and, with Smart App Control on, may refuse it. A Microsoft Store package is signed by Microsoft's certificate at no cost and shows our publisher name (ClearCraft Labs), so it is the free route to a trusted Windows install.

The Store has rules the installer doesn't: updates come from the Store, an app may not download programs to run, and a packaged app's registry writes under HKCU are private to the package.

Fuselane fetches yt-dlp, deno and ffmpeg (`helpers.rs`) for videos from pages, and runs them.

## Decision

The owner chose "option A": the Store copy has everything except videos from pages.

- Page videos (yt-dlp, deno, ffmpeg) are off everywhere in the Store copy, with one plain message saying the Store version doesn't include them and the installer from fuselane.app does. ffmpeg is used only by page videos (`media.rs` join and MP3), so it is not bundled.
- The in-app updater is off (the Store updates the app).
- The browser extension's helper isn't registered in the first Store version (registry writes would be invisible to the browsers).
- Start at login is off in the Store copy (the autostart plugin writes a Run key that Windows never reads for a package). A StartupTask needs WinRT bindings, which means a new dependency; later.
- The package declares `runFullTrust` (Fuselane is a normal desktop program), the network capabilities, the `fuselane` and `magnet` protocols, `.torrent` files, and a firewall rule for Nearby's port only.
- The detection is `store.rs`, built like `flatpak.rs`: pure decisions of one flag, one cached detection, tests that inject the flag. The NSIS installer, macOS, Linux and Flatpak behave exactly as before.

- The Store copy shares nothing it could damage with an installer copy on the same PC. A package edits existing files under `%APPDATA%` in place but keeps the files it creates (lock, write-ahead log) in a private folder, so two copies on one `jobs.db` could corrupt the list. Its data folder is `Fuselane Store` (`crates/core/src/home.rs`; detection in `fuselane_storage::package`, one place), its Tauri identifier is `app.fuselane.store` (single-instance mutex, window state, web view profile), its Credential Manager service name and its local API pipe have their own names. `FUSELANE_HOME` still wins. The CLI and the browser extension's helper are never packaged, so they keep the normal folder and pipe and never reach a Store copy.
- Package detection fails open (an unexpected Windows answer means "not packaged") and logs the number once.

## Consequences

- A second packaging route to keep in sync (`packaging/msix`, `.github/workflows/windows-store.yml`).
- Page videos stay available only from the installer. Revisit if the Store's policy allows fetching pinned, checked programs.
- Start at login and the browser extension return in the Store copy once they have a package-safe route (StartupTask; a registered native-messaging manifest inside the package).
