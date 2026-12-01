# Microsoft Store package (MSIX)

Fuselane for the Microsoft Store ([ADR 0015](../../docs/adr/0015-microsoft-store-build.md)). The Store signs the package with Microsoft's certificate, so Smart App Control and SmartScreen let it run from the first install, and Windows shows our own publisher name (ClearCraft Labs), at no cost (ADR 0009). The installer from fuselane.app stays; this is a second route for Windows 10 and 11.

The owner's decision ("option A"): **the Store copy has everything except videos from pages.**

| File | What it is |
|---|---|
| `AppxManifest.xml` | The package manifest, with `{{...}}` placeholders the script fills |
| `Assets/*.png` | The icons, rendered from `packaging/brand/app-icon.svg` |
| `render-assets.mjs` | Renders `Assets/` (`node packaging/msix/render-assets.mjs`, uses the repo's Playwright Chromium) |
| `../windows-msix.ps1` | Packs the program into the `.msix`; `-Test` installs, starts and removes a signed test copy |
| `../../.github/workflows/windows-store.yml` | Builds and tests it on a Windows runner (manual, and on changes to these files) |

## Identity

Three values come from Partner Center (the reserved app's **Product identity** page). They are not secrets (they sit in the package), so they are repository **variables**, not secrets:

| Repository variable | Value |
|---|---|
| `MSIX_IDENTITY_NAME` | `ClearCraftLabs.Fuselane` |
| `MSIX_PUBLISHER` | `CN=79ABA83B-F881-4613-815E-D39A10AEB430` |
| `MSIX_PUBLISHER_DISPLAY_NAME` | `ClearCraft Labs` |

Without them the script uses a test identity (`ClearCraftLabs.Fuselane.Test`, `CN=FuselaneTest`): fine for `-Test`, refused by the Store.

## Build

On GitHub: **Actions, Windows Store package, Run workflow.** It builds the app the way the release does (`tauri build --no-bundle`), packs it, installs a copy signed with a throwaway certificate, checks it, removes it, and leaves the unsigned `fuselane-store-msix` artifact (the `.msix` to upload). It never touches `release.yml`.

By hand on Windows 10 or 11 with the Windows SDK (`makeappx`, `makepri`, `signtool`):

```powershell
pnpm install --frozen-lockfile
pnpm --filter @fuselane/desktop tauri build --target x86_64-pc-windows-msvc --no-bundle
./packaging/windows-msix.ps1 -Exe target/x86_64-pc-windows-msvc/release/fuselane-desktop.exe -Out msix
```

Add `-Test` to install and check it. **It installs into Windows: use CI or a spare PC.** The Store copy has its own data folder, so a Fuselane already on the PC is not touched (see below).

Only stable versions go to the Store: the package version is `X.Y.Z.0` from `Cargo.toml`, so a beta and the final release would collide.

## What `-Test` checks

It never runs on macOS or Linux. On Windows it checks that the package installs, holds the program, `LICENSE`, `NOTICE` and `resources.pri` and no yt-dlp, deno or ffmpeg, and that Windows read the protocols, `.torrent` and firewall declarations. It then starts the app through `shell:AppsFolder` (so it has its package identity) and checks that the process runs from the package folder and that its log says what the Store copy turns off. The log line is built from the same functions the app acts on (`store.rs`, `startup_line`):

```
running from the Microsoft Store package (self-update: off, page videos: off, start at login: off, browser extension: off)
```

It also checks that the package's private folder has `Fuselane Store` and never the installer's `Fuselane`. That is how the updater is checked from outside: the app's decisions are unit-tested (`store::tests`, the `in_the_store_copy_*` tests in `helpers.rs`, `service.rs`, `api_bridge.rs`), and the log shows the real package detection reached them. Nothing here proves the Store's own update flow; that needs a published listing.

## What differs in the Store copy

| | Installer, macOS, Linux, Flatpak | Microsoft Store copy |
|---|---|---|
| Updates | Signed feed, in-app (the Flatpak: Flathub) | The Store. The window says so; `fuselane update` refuses; no feed check is made |
| Videos from pages | yt-dlp, deno and ffmpeg fetched and run | Off everywhere (window, extension, local API, remote, CLI). One message: "The Microsoft Store version doesn't include videos from pages. The installer from fuselane.app does." No program is fetched, found on the PATH, or run |
| ffmpeg | Fetched for page videos | Not bundled: nothing else uses it (`media.rs` is its only caller) |
| Browser extension | Helper registered in each browser | Not registered (a package's HKCU writes are private to it; browsers never see them). Settings says so (as for the Flatpak); the **Extension** item is hidden from the sidebar, rail and tabs, and a request for that page lands on Downloads (the Flatpak keeps its item) |
| Start at login | Autostart plugin (Run key) | Refused with a message: the plugin's Run key would be private to the package. A StartupTask needs WinRT bindings (a new dependency) |
| `magnet:`, `.torrent`, `fuselane://` | Registered by the installer's hooks, never as the default | Declared in the manifest (`uap3:Protocol`, `uap3:FileTypeAssociation`); the link or path arrives as the first argument, as before |
| Firewall | Windows asks on first run | A rule from the manifest: this program, inbound TCP and UDP 53317, Private and Domain networks only |
| Helper licences list (Settings) | Shown | Hidden: nothing is fetched |

### What else would differ (checked in the code, not yet on a real PC)

- **Data folder.** A package opens an existing file under the real `%APPDATA%` and **edits it in place**, but keeps the files it *creates* (the lock, `jobs.db-wal`, `-shm`, logs) in its own private folder ([Microsoft: how packaged desktop apps run](https://learn.microsoft.com/windows/msix/desktop/desktop-to-uwp-behind-the-scenes)). On a PC with the installer's copy, two copies on one `jobs.db` would each hold their own lock and write-ahead log and could damage the list. So the Store copy never uses `%APPDATA%\Fuselane`: `fuselane_core::home` gives a package `Fuselane Store` (`Fuselane Store Dev` for a debug build). Which build is a package is decided once, in `fuselane_storage::package` (a crate `core` already builds on, so no new dependency). `FUSELANE_HOME` still wins. A package keeps `Fuselane Store` in its private folder (`%LOCALAPPDATA%\Packages\<package family>\LocalCache\Roaming\Fuselane Store`) and uninstall removes it. The installer's copy and the Store copy never see each other's downloads list; moving between them is Export and Import in Settings.
- **"Show data folder" and the log folder** open `%APPDATA%\Fuselane Store`, which Explorer doesn't show the package's files in. Reading the log from outside means the private folder above.
- **Single instance.** The single-instance plugin names its mutex and window after the Tauri identifier, so the Store copy runs with its own identifier, `app.fuselane.store` (set in `main.rs`, `apart_from_installer`, only in a package): launching one copy no longer hands over to the other. The "one Fuselane per data folder" lock is in each copy's own folder.
- **Tray** (`Shell_NotifyIcon`) works from a full-trust package.
- **Notifications** use `tauri-plugin-notification` with the app id `app.fuselane`. A packaged program has its own app user model id; **unverified** whether Windows shows the toasts under it. Try "Download link copied" and a finished download on a real PC.
- **Firewall.** Nearby (TCP 53317, and UDP 53317 for announcements) is covered. Other listeners are not, on purpose: the phone page binds a free port chosen by the system (`crates/nearby/src/web.rs`), Nearby falls back to a free port if 53317 is taken (`crates/nearby/src/server.rs`), and remote control uses the port its owner sets (`remote.rs`; default `fuselane_rpc::DEFAULT_PORT`). Whether Windows shows its allow prompt for those from a package is **unverified**; if it doesn't, a phone can't open the phone page until a rule exists.
- **WebView2.** The Tauri window needs the WebView2 runtime, which Windows 10 (since 2022) and 11 ship. The manifest declares no dependency on it.
- **The CLI** (`fuselane.exe`) and the browser extension's native host are not in the package and are never packaged, so they use the normal `Fuselane` folder and the normal local API pipe. `fuselane` commands therefore act on the **installer's** download list (or find no Fuselane running), never on the Store copy's: the Store copy's list lives in its private `Fuselane Store` folder and its API pipe is named `fuselane-api-store-<user>`. Pointing `FUSELANE_HOME` at that private folder from the CLI is unsupported. `fuselane update` against a Store copy is not possible, and a Store copy refuses it anyway.
- **A list written by a newer Fuselane.** The "Your download list is from a newer Fuselane" window offers to update; in the Store copy that button answers "Updates come through the Microsoft Store."

### Shared with an installed copy when both are installed

Checked in the code; **not tried on a real PC.** "Only one runs" and "both run" mean the installer's copy and the Store copy.

| State | Where | Only one runs | Both run |
|---|---|---|---|
| Downloads list, settings, lock, logs, Nearby identity | `crates/core/src/home.rs` (`windows_folder`) | Its own folder | Separate folders (`Fuselane`, `Fuselane Store`): independent |
| Proxy passwords in Credential Manager (not virtualised for a package) | `apps/desktop/src-tauri/src/service/secrets.rs` (`service_name`: `app.fuselane.Fuselane`, the Store: `app.fuselane.Fuselane.Store`) | Its own entries | Separate service names: neither overwrites or deletes the other's `proxy:<network>` entries |
| Single-instance mutex and window | tauri-plugin-single-instance, from the identifier (`main.rs` `apart_from_installer`, `startup.rs:246`, `main.rs:1919`, `main.rs:2261`) | Normal | Own identifier in the Store copy: independent. Without it the second launch would hand over to the first and exit |
| Web view profile (`localStorage`: language, dismissed tips) | Tauri defaults it to `%LOCALAPPDATA%\<identifier>` on Windows (`tauri` `manager/webview.rs`): `app.fuselane` for the installer, `app.fuselane.store` for the Store copy | Its own | Separate profiles with no extra setting. `-Test` looks for `app.fuselane.store` under the package's `LocalCache\Local` and under the real `%LOCALAPPDATA%` and says which. If it is in the real one, uninstalling the package may leave that folder behind (a package removes only what it redirected into its private folder) |
| Window position (window-state plugin) | `%APPDATA%\<identifier>` | Its own | Separate (identifier) |
| Local API (extension, CLI, `fuselane update`) | Windows named pipe `\\.\pipe\fuselane-api-<user>` (`crates/api/src/client.rs`), exclusive first instance (`crates/api/src/server.rs:496`) | Owns the pipe | Store copy: `fuselane-api-store-<user>`; before this the second copy to start would have had no API and the first's CLI/extension would have talked to the wrong list |
| Nearby port 53317 (TCP) and multicast (UDP 53317) | `crates/nearby/src/server.rs:635` (falls back to a free port), `crates/nearby/src/discovery.rs:22` (address reuse on) | Uses 53317 | The second takes a free TCP port; both hear announcements; each is its own device (own identity), so a computer may list itself twice. If the **Store** copy is the one on the fallback port, the firewall rule (53317 only) doesn't cover it |
| Remote control port | `crates/rpc/src/lib.rs:36` (6800 by default), `remote.rs:363` | Normal | A second copy asked for the same port says "Port ... is in use" (no crash). Settings are per copy |
| Phone page port | `crates/nearby/src/web.rs:916` (port 0) | Normal | Separate free ports |
| Temp files | `feeds.rs:124` (random name), `main.rs:1014` (update, unreachable in the Store copy); fallbacks to `%TEMP%\fuselane*` only if no data folder can be found (`main.rs:1481,1957,1980,2000`, `helpers.rs:425`, `tether_kit.rs:158`) | Normal | Random names don't collide; the fallbacks only apply if `%APPDATA%` is missing, which also breaks everything else |
| Notifications | `tauri-plugin-notification` uses the identifier as the app id | Own id | Separate ids (unverified how Windows shows toasts from a package) |
| Browser extension native host registration | `register_browser_host` (`main.rs`) | The installer's copy registers its exe | The Store copy never registers, so the extension keeps talking to the installer's copy |

## Submit to the Store

1. **Partner Center**: Apps and games, the reserved **Fuselane** (`ClearCraftLabs.Fuselane`). Set the repository variables above from its Product identity page.
2. Run the **Windows Store package** workflow on the commit to ship (a stable version). Download the `fuselane-store-msix` artifact.
3. **New submission**, Packages: upload the `.msix` (unsigned is right: the Store signs it). Check the package's identity matches the app's.
4. **Properties and Store listing**: category Utilities and tools; description, screenshots and the privacy policy link (the site's; Fuselane sends nothing about you). Say in the description that videos from pages are in the installer from fuselane.app, not here.
5. **Notes for certification**: paste the `runFullTrust` justification below, and say that the app has no in-app updater, downloads no programs, and opens only the one firewall port described above.
6. **Age rating, pricing (free), availability**, then submit. Review takes about a day or more; the first submission can ask questions about `runFullTrust`.

### `runFullTrust` justification (paste into Partner Center)

> Fuselane is a desktop download manager written in Rust (a Tauri application). It needs the full-trust process model because it is an ordinary Win32 program, not a UWP app. It sets Win32 socket options (IP_UNICAST_IF) to bind each connection to a specific network adapter, so one download can use Wi-Fi, Ethernet and a USB-tethered phone at the same time, and it reads the computer's network adapters. It writes downloads to folders the user chooses anywhere on disk, serves a local web page to phones on the user's own network (the Nearby and phone-page features), and opens `.torrent` files, `magnet:` links and `fuselane://` links from other programs. It doesn't ask for any other restricted capability, doesn't download or run other programs, doesn't update itself, and has no background service or startup entry.

## Not in the first Store version

- Videos from pages (yt-dlp, deno, ffmpeg): revisit if the Store's policy allows fetching pinned, checked programs, or if a different route (a signed helper in the package) is wanted.
- The browser extension helper: needs a native-messaging manifest the browsers can find from inside a package.
- Start at login: a `desktop:StartupTask` with WinRT, which needs a new dependency (`windows` crate).
- `unvirtualizedResources` is deliberately not requested.
