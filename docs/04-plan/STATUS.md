# Status

> Update this file at the end of every working session (Claude does this as part of the workflow in CLAUDE.md). Newest entry on top of the log.

## Now

- **Phase:** **1.0 stable**: **`v1.2.1` 2026-12-23** (one-line Linux install, Add to apps for a downloaded AppImage, serde_json security update); **`v1.2.0` 2026-12-01** (Android over USB on a Mac with TetherKit; not yet tried with a real Android phone); **`v1.1.1` released 2026-11-30** (upload and message retries, selections, View while sending); **`v1.1.0` released 2026-11-30** (Send rebuilt: phones, Nearby, links, remote page); earlier: **`v1.0.2` released 2026-11-22** (crash-safe finishing via a publish journal (L-54), resume into the same file after an early kill, update version bound to its signature and never older); earlier: **`v1.0.1` released 2026-11-21** (stability release from a deep review of 1.0: the ticker panic that stopped retries/schedules/allowances, a second launch pausing every download, non-ASCII crashes, offline torrent loss, Remove-keep-files deletions, Nearby sync crash and hardening, SQLite/zip security updates, extension click and integrity checks; findings in ../fuselane-scan/FINDINGS.md); earlier: **`v1.0.0` released 2026-11-07** (same app as beta.18; the owner chose 1.0 before the real-hardware checklist, the soaks and Windows signing, which stay open as known limits); earlier: **`v0.1.0-beta.18`** 2026-11-07 (missing files leave the list without a question, MP3s made whole even across a restart, security updates); earlier: **`v0.1.0-beta.17`** 2026-10-16 (Send batches, video auto-open, rustls and zip security updates; beta.16 was built but never published); earlier: **`v0.1.0-beta.15`** 2026-10-14 (video tools set up by themselves on every system, Open this page in Fuselane, Send shows devices at once); earlier: **`v0.1.0-beta.14`** 2026-10-12 (`fuselane update`, plain `brew upgrade`); **`v0.1.0-beta.13`** 2026-10-12 (extension takes every download with a live popup, instant pause, hand-offs that start at once, a lasting Mac signature; the website moved to its own private repo, fuselane-site); earlier: **`v0.1.0-beta.12`** 2026-10-11; **`v0.1.0-beta.10` published 2026-10-10** (verified: checksums, universal binary, self-test incl. Nearby, update feed for 4 platforms, Homebrew cask; site redeployed to fuselane.app; Search Console verified with the sitemap submitted; extension 0.2.0 submitted to the Chrome Web Store). Still open after 1.0: the real-hardware checklist (needs a phone and other computers), two weeks of 24 h soaks, Windows signing, store listings.
- **P3 done (tested, committed):**
  - Engine snapshots for the UI (per-network bytes, rates, streams; 180 ring ticks with fill, owner, in-flight).
  - `core::runner`: one job runner shared by the CLI and the desktop app (link checks, network choice, Happy Eyeballs connects, store bookkeeping, plain-language errors). `core::home`: one shared download list.
  - `apps/desktop/src-tauri`: Tauri 2 shell + `Service` (3-slot queue, pause/resume/remove, crash recovery, live events). 12 service tests against the hostile server, including break tests (duplicate links, 0-byte files, range-ignoring servers, a 30-job flood).
  - `apps/desktop`: React UI with the live Fuse Core, Stream, list, New download dialog, Networks and Settings; compact/regular/wide layouts; light/dark/system. In a plain browser it runs a labelled demo engine (`src/lib/demo.ts`, URL params documented at the top).
  - **32 Playwright UI tests** (WebKit + Chromium) are part of `tools/check.sh` and CI.
  - Real-world bugs found and fixed this session: IPv6 source binding hung downloads (L-109); 429 on the probe ended downloads (L-110); CLI and app used different databases (L-111); "0 B" for fast completed downloads (L-112); dialog focus (L-113).
  - Verified in the real window: a 300 MB download over **Ethernet (en0) + Wi-Fi (en1)** at ~50 MB/s, byte-exact; finished screen shows Ethernet 73%, Wi-Fi 27%.
  - Workspace: **156 Rust tests + 44 UI tests, all green**.
- **Run it:**
  - UI in a browser (demo data): `pnpm --filter @fuselane/desktop dev`, then open http://localhost:5190.
  - Real app: `pnpm --filter @fuselane/desktop build`, then `cargo run -p fuselane-desktop --features tauri/custom-protocol` (or `pnpm --filter @fuselane/desktop tauri dev`). Debug builds keep their list in `app.fuselane.dev`, never the installed app's `app.fuselane`; set `FUSELANE_HOME` to a temp folder for throwaway runs.
- **P4 beta:** **`v0.1.0-beta.9` published 2026-10-10** (B9.1–B9.10 download features, Send radar, receiver cancel, crash reports and Report a problem; verified: checksums, universal binary, self-test incl. Nearby, live feed for 4 platforms, probe unchanged, Homebrew cask). Site live at https://fuselane.app (Cloudflare Pages; IndexNow accepted). Earlier: **`v0.1.0-beta.8` published 2026-10-09** (the four reported fixes, mirrors, start at a time, name taken, open/unpack when done, type filter, torrent priorities and Play, Nearby with LocalSend and a phone page; approved by the owner from screenshots; verified: checksums, universal binary, DMG layout, self-test incl. Nearby, live feed for 4 platforms, the live package verified after a bonded fetch, Homebrew cask). Earlier: **`v0.1.0-beta.7` published 2026-10-09** (torrent Peers tab with which network carries each peer, pieces strip, tabs, motion foundations; approved by the owner from screenshots first). Earlier: **`v0.1.0-beta.6` published 2026-10-09** (a designed macOS disk image: background, large icons, first-open steps; the release workflow sets `TAURI_BUNDLER_DMG_IGNORE_CI`, without which Tauri drops the Finder layout on CI, and checks the image has it). Earlier: **`v0.1.0-beta.5` published 2026-10-09** (Fuse Send, redirects fixed, per-download limits, Download later, automatic retries, export/import, copied links, Move to Trash; verified: checksums, universal binary, self-test, `fuselane://` in the macOS plist and the Linux desktop entry, live feed for 4 platforms, site and `/s` page live, Homebrew cask). Earlier: **`v0.1.0-beta.4` published 2026-10-09** (torrents, browser extension host, sign-in pages; verified: checksums, universal binary, self-test, host mode, live feed for 4 platforms, Homebrew cask). **Release checklist includes the Homebrew cask** (`packaging/homebrew/update-cask.sh <tag>` in `ArshPunisher/homebrew-tap`): beta.2 and beta.3 missed it, so the tap jumped from beta.1 to beta.4. Earlier: **`v0.1.0-beta.3` published 2026-10-08** (data allowances, new logo and icon, updated message). Site has SEO, share card, favicons, sitemap; IndexNow pinged on every release; Google Search Console waits for the owner's verification tag. Earlier: **`v0.1.0-beta.2` published 2026-10-08** (real update from beta.1 verified with the owner's one click). Download page live at https://arshpunisher.github.io/fuselane/. Earlier: **`v0.1.0-beta.1` published 2026-10-08** (pre-release, 16 files). Verified after publishing: macOS app checksum + self-test, live update feed (4 platforms), the Homebrew cask, and the live install script. Release workflow builds macOS universal (ad-hoc signed), Windows x64, Linux x64/arm64 natively, checks contents, self-tests the packaged app, and drafts a pre-release with SHA256SUMS. Publishing a release deploys the signed update feed to https://arshpunisher.github.io/fuselane/updates/latest.json. Updater key: `~/.tauri/fuselane.key` (password in Keychain "Fuselane updater key password"; both are GitHub secrets). Homebrew tap: `ArshPunisher/homebrew-tap` (`brew install --cask arshpunisher/tap/fuselane`) (cask from `packaging/homebrew/update-cask.sh <tag>`).
- **Next steps, in order:**
  3. 4.3 Windows signing: SignPath dropped 2026-12-01 (ADR 0009: the publisher users see must be our own). The installer stays unsigned.
  5. **P5 torrents in progress:** engine (SOCKS5 proxy per network, path safety, file selection, edge-piece cleanup, credit for verified bytes, resume after restart) and the desktop app (magnet, Open .torrent, paste, drop, Choose files, torrent detail with per-network peers and credit). Verified in the real window: Debian 13.7 netinst over Ethernet + Wi-Fi at 16 MB/s, SHA-256 matched, credit 62%/38%. **Torrents also follow** speed limits, slow mode and data allowances (uploads count too), and the sidebar shows torrent speed per network. Sharing after download is opt-in with ratio and time limits. **Known gaps:** DHT and UDP tracker packets go out on the OS's default route and aren't counted toward allowances (small, ADR 0006). Opening magnet links and .torrent files from the OS works (verified on macOS with open -a; Windows and Linux packaging untested on real machines yet). CI fixed 2026-10-08: the proxy forwarded the BitTorrent handshake in two writes, which broke every peer connection on Linux (L-123); Windows runners read their Hyper-V card as virtual. Next: 5.9 upstream librqbit PR, then P3 leftovers.
- **Repo:** public at https://github.com/ArshPunisher/fuselane (pushed 2026-10-08). First CI run **green on macOS, Windows and Linux**. `main` blocks force-push and deletion. Push only `main` and only when the owner says "push"; spikes stay local.
- **Waiting on the owner, and what's next:** see [PENDING.md](PENDING.md).
- **Environment:** Rust via rustup (`source ~/.cargo/env`), cargo-nextest, cargo-deny, actionlint (Homebrew), Node 24, pnpm 11, Playwright WebKit + Chromium, gh logged in as ArshPunisher. macOS has no `timeout` command. Screen recording is granted (capture a window with `screencapture -l<id>`; find the id with a CGWindowList script); clicking is not (no Accessibility), so drive the real window with `FUSELANE_DEV_ADD=<url>` in debug builds. macOS notifications only work from a bundle: `pnpm --filter @fuselane/desktop tauri build --debug --bundles app`, then run `target/debug/bundle/macos/Fuselane.app/Contents/MacOS/fuselane-desktop`.

## Log

### 2026-12-20, Linux installs like a normal app

- **Done:** `packaging/linux/install.sh` (x64: the AppImage for this user with a menu entry and icons, no password; arm64: the .deb or .rpm through the package manager; `--uninstall`), with `test-install.sh` in CI; a downloaded AppImage offers **Add to apps** in its window (`src/app_menu.rs`, `AppMenuBanner.tsx`, English and Hindi); README, release template, PLATFORMS.md, hardware checklist.
- **Checked on CachyOS (KDE):** the script against the real v1.2.0 release, and a locally built AppImage: added itself, then opened from the installed copy after the download was deleted.
- **Not verified:** a real arm64 machine (faked in the tests), Ubuntu and Fedora desktops, the UI tests in WebKit (Playwright's WebKit doesn't run on Arch), start at login and self-update from the installed copy.
- **Next:** release, so the AppImage has the button; put the command on fuselane.app's download page (the site isn't in this repo).

### 2026-12-01, Microsoft Store package (MSIX), option A (not committed)

- **Decision (owner):** the Store copy has everything except videos from pages (option A); in the first version it also has no start at login and no browser-extension helper (both need a package-safe route). ADR 0015.
- **Done:** `store.rs` (detects an MSIX package with `GetCurrentPackageFullName`, pure decision functions, tests with an injected flag). In the Store copy: no self-update (window, `fuselane update`, startup window), no yt-dlp/deno/ffmpeg fetched, found or run and page videos refused from every entry (window, extension, local API) with one plain message, no browser-helper registration, start at login refused, helper licences hidden, plain notes in Settings, the welcome and New download. ffmpeg is not bundled: only page videos use it. `packaging/msix` (manifest with `fuselane`, `magnet`, `.torrent` and a firewall rule for port 53317 on Private and Domain networks, icons rendered from the brand icon), `packaging/windows-msix.ps1` (`-Test` installs, starts and removes a signed test copy), `.github/workflows/windows-store.yml`. Playwright tests for the Store states at 1440 and 375 px.
- **Follow-up (review):** the Store copy no longer shares anything with an installer copy: own data folder `Fuselane Store` (`core::home`, detection moved to `fuselane_storage::package`), own Tauri identifier and web view profile, own Credential Manager service name, own local API pipe; an unexpected package-detection answer is logged once. The CLI keeps the normal folder, so `fuselane` commands never act on a Store copy's list. Table in `packaging/msix/README.md`.
- **Not verified:** nothing has run on Windows (the Windows target needs the MSVC C toolchain, so `cargo check` for it was not possible here); the PowerShell script was not parsed; the manifest was only checked for well-formed XML.
- **Next:** run the Windows Store package workflow; try the package on a real PC (see `packaging/msix/README.md`, "What else would differ"); submit in Partner Center.

### 2026-12-01, SignPath dropped

- **Done:** every current statement that Windows signing through SignPath is coming is gone (README, docs, ADR 0009, the website). Dated history and research keep theirs. Microsoft Store name "Fuselane" reserved (ClearCraftLabs.Fuselane, 9P5G97S091FH). winget PR 474317 moved to 1.2.0.
- **Next:** decide whether and how to make a Microsoft Store build (owner).
- **Blocked:** winget waits for a moderator.

### 2026-12-01, Android over USB on a Mac sets itself up (B10.4c, built 2026-10-21, for 1.2.0)

- Owner asked for TetherKit (MIT, the open-source RNDIS driver for macOS) to install itself like the video helpers, with its licence fully shown. ADR 0014.
- `tether_kit.rs`: pinned TetherKit 0.1.5 (SHA-256, 2 MB) fetched over every network on request, unpacked safely (only `TetherKit.app/`, symlinks only to siblings), checked by bundle id, put in `<home>/tools`, then opened. A copy in Applications or Homebrew is used instead. Apple silicon with macOS 14+ only; Intel Macs and macOS 13 get a plain message. Fuselane never asks for the password; TetherKit's own first run installs its helper.
- UI: Networks page section and the welcome's Android tip (set up, progress, error with Try again, steps, Open TetherKit); licence in full; Settings, About lists every helper program with its licence and project page. NOTICE updated. Hindi for every new string.
- Tests: 11 Rust tests (pin, hash refusal, zip escape, symlink escape, one download for two asks, person's own copy, errors), the real download checked by hand (`--ignored the_real_tetherkit`, passed on this Mac), 4 UI tests in Chromium and WebKit.
- Next: try it with a real Android phone on this Mac (L8 checklist), then release.

### 2026-11-30, Nearby redesign (1.1.0)

- The owner chose: phone page "Core" (ring) with chat, the Send page "Side" (radar kept as it was, orange code card, Files/Chat with a thin header), everything compact. Mockups: `../fuselane-phone-designs`.
- Every phone that scans is its own device: key in a cookie, own chat and files, rename, remove (the link changes), all phones at once. Phone page protocol changed (`/poll`, `/join`, `/name`; `/files` and `GET /text` are gone); Tauri commands `nearby_phone_send/rename/remove` replace `nearby_phone_offer`, `nearby_phone_text` takes `to`.
- Changed on purpose: phone texts no longer go to the clipboard by themselves; clicking a device opens it instead of the file picker; "Send what I copied" is gone (paste into the message box).
- After the owner's first try on an iPhone: the keyboard no longer pushes the chat off; the phone page never changes (ring + tiles of what was sent and received); the Send page has a panel that's always there (a strip of devices when there's more than one), the code pops up from Connect phone, tiles with pictures and View; the sidebar closes to a rail (always on Send).
- Send by link redesigned (the owner's pick, "One bar"): one bar to choose or drop a file and to open a link, files as cards with pictures, View for what arrived (`view_received`, same rule as Nearby), the long text behind (i), drops anywhere on the page. The Send page is now in the axe tests.
- A phone that comes back through another browser: the computer asks "Same phone as …?" and only a Yes puts them together ([NEARBY.md](../03-architecture/NEARBY.md)).
- Remote page redesigned (the owner's pick, "Core"); checked against the real endpoint in Chrome and WebKit. `cookie` 0.18.3 for RUSTSEC-2026-0594.
- 1.1.0 published 2026-11-30 (feed, Homebrew). 1.1.1: retries after a lost answer, selections kept apart, View while sending, countdown. Known: the phone page is plain HTTP; winget waits for Microsoft's moderators (PR 474317).
- Next: try it on real phones (iPhone, Android, iPad), the owner's check, then release.

### 2026-11-22
- 1.0.2: L-54 publish journal plus start-up and CLI recovery, an early-kill resume fix, update version bound to its signature on every path (#16 and an agy Neon review: 11 fixed, 2 rejected with reasons). #14 measured (write path ~0.64 s CPU per GiB; no gain from buffering, not changed). Real Debian ISO downloaded, sha256 OK.

### 2026-11-21
- Deep review of v1.0.0 (8 lanes; about 155 raw findings, the serious ones checked against the code): 1.0.1 fixes 2 critical-class and 6 high bugs plus many medium ones, each with a test that failed first. Full gate green: 726 Rust, 447 UI, extension e2e, cargo deny.
- Still open: write-path CPU (measure on a real download), update version binding, L-54 publish intent, the Windows pipe ACL (needs Windows), the Linux .deb in-app update (check on Linux), signing secrets into a protected `release` environment (owner), and chrono (blocked upstream by librqbit-dht).

### 2026-11-07, stores after 1.0.0

- **winget:** PR microsoft/winget-pkgs#474317 (`New package: ArshPunisher.Fuselane version 1.0.0`), CLA signed by the owner's account; waits for Microsoft's validation and a moderator. Manifests in `packaging/winget/manifests/.../1.0.0`.
- **Flathub:** manifest on 1.0.0 (`--own-name` dropped, screenshots pinned to the tag). New `.github/workflows/flatpak.yml` builds it on Linux: lint (manifest, metainfo, desktop file, repository), the packaged self-test inside the sandbox (byte-exact over 2 networks) and a window screenshot all pass. The submission branch is pushed to `ArshPunisher/flathub` `add-fuselane`; **the owner opens the PR by hand** against `new-pr`: Flathub's rules forbid AI-made submission PRs and ask for a video of the app on Linux and disclosure of AI-written packaging.
- **Homebrew:** cask on 1.0.0. Chocolatey, AUR and Snap need the owner's own accounts.

### 2026-11-07, 1.0.0, the first stable release

- The owner asked for a stable release and chose **1.0.0** over 0.1.0, knowing the 1.0 gates (real-hardware checklist, 24 h soaks, Windows signing, store listings) are still open; they're listed as known limits in `docs/release-notes/v1.0.0.md`.
- Checked before tagging: CI green on main (macOS, Windows, Linux), `cargo deny` clean today, security pass (guidance mode) over every change since beta.17 (nothing found; the updater key and CSP are unchanged), and nothing in the app, installers or feed assumes a beta version. The release template no longer says "This is a beta".
- No code changes since beta.18: version bump only.

### 2026-11-07, owner's bug reports: missing files, MP3 left as two files (released as beta.18)

- **Remove on a missing file asked keep-or-trash, then failed.** `RemoveButton` (TransferDetail.tsx) now removes a `job.missing` download at once; `Service::trash_file` treats `file-missing` as done (removes from the list). Tests: `trashing_a_file_that_is_already_gone_just_removes_it`, UI "a missing file's bin icon just takes it off the list".
- **Audio (MP3) gave .m4a + .mp3.** Not reproduced in the engine (a real YouTube MP3 download ended with one file, 3 of 3). Gap found: the MP3 join left the saved `media_joins` list when ffmpeg started, so a quit mid-conversion left the .m4a beside a partial .mp3 for good. Now the MP3 join stays saved until done (dedup through `joining`), ffmpeg writes a hidden `.<name>` file renamed when complete, and the list shows `sound: converting` ("Making the MP3…"). If the owner sees two files again, ask which OS and where (folder or list).
- **`cargo deny` was failing on main**: rustls-webpki, webpki-root-certs, ctutils, tokio, yanked async-executor/clipboard-win updated; tauri-plugin-updater 2.14.1 drops zip 4.6.1 (its exception removed); zbus 5's unmaintained zvariant/zbus_names ignored with the reason.
- Gate: `tools/check.sh` all green (692 Rust tests, 409 UI tests). TetherKit work (branch `feat/tetherkit-setup`) is still uncommitted and not in this release.

### 2026-10-16, Send batches, video auto-open, rustls, zip 9 (released as beta.17)

- **Send groups a phone selection into one tile.** The phone page sends a batch id, index and totals; `nearby.rs` groups, orders newest first (`order()`), and cancel/clear accept a batch id. A cancelled batch also makes the phone page answer later files with 409, so the phone stops instead of reopening the tile (found by CodeRabbit, test `a_cancelled_selection_refuses_the_files_the_phone_has_not_started`). UI: `BatchTile`, `nearbyGroups.ts`, Hindi strings with running wording.
- **Video pages open straight in Get the video.** `api_bridge.rs` `is_video_page` sends `fuselane-video:<url>` for a single YouTube/Vimeo video page. The extension is unchanged (0.4.2 stays the approved build), so the store listing stays neutral.
- **`cargo deny` was failing on main** (RUSTSEC-2026-0346 to 0349, rustls); `cargo update -p rustls` to 0.23.46 fixes it.
- **zip yanked (beta.16 never published).** The maintainers yanked every zip up to 9.0.2 (extract() advisories), so `cargo deny` failed in CI on the beta.16 build. Desktop now uses zip 9.0.4; zip 9 drops a leading root in `enclosed_name`, so `unpack.rs` refuses absolute and drive-letter names itself (test `hostile_paths_are_refused_and_leave_nothing_behind` caught it). `tauri-plugin-updater` 2.13.2 still pulls the yanked zip 4.6.1; allowed in `deny.toml` with the reason (it only opens our signed update bundles). Remove when the updater moves on. Released as beta.17.
- Gate on merged main: `tools/check.sh` all green (407 UI tests passed, 1 skipped). Not tested on real hardware: a YouTube click via the extension and a multi-file send from a real phone. Known gaps: one failed file in a PC-to-PC session fails the whole session; transfers are not kept after a restart.

### 2026-10-14, owner's bug reports (not committed, not released)

- **Videos from pages set themselves up (L-128, STEPS B10.4b).** On Windows "Get the video from this page" said to run `winget install yt-dlp`. Now the first video page fetches yt-dlp, ffmpeg (join video and sound, MP3) and deno (YouTube's JavaScript checks) itself: pinned versions with pinned SHA-256s, over every network, into `<app data>/tools`, with a progress bar in the Get the video dialog (`apps/desktop/src-tauri/src/helpers.rs`). Nothing is added to the installers, so signing, notarization, portable, Homebrew and Flatpak are unaffected. A copy the person installed still works; Fuselane's yt-dlp runs `-U` (at most hourly) when a page fails to read, and an old system yt-dlp gets a fresh Fuselane copy next to it. Errors only after a real attempt (offline, checksum, disk, blocked by security software), each with Try again. ffmpeg missing when parts finish: fetched, then joined. Helpers no longer flash a console window on Windows. Licences in NOTICE; threat T17 in SECURITY.md. Verified on this Mac with the real downloads (`cargo test -p fuselane-desktop -- --ignored the_real_helpers`: all three fetched and checked, a real YouTube page read with 1080p offered, 33 s).
- **Send → Nearby showed other computers only after a restart (L-126).** Discovery read the network addresses once at start, one receive error ended it, one gone address stopped all announcing, a slow device stalled the loop. It now follows the networks every tick, survives Windows reset errors, and the Send page asks again on each visit.
- **Extension popup on YouTube (Edge, Windows) had no video button (L-127).** Not a bug: 0.4.1 removed it for the Chrome Web Store. New policy-neutral "Open this page in Fuselane" on every page (`page.open`), which opens New download with the link, where Get the video works.
- **Extension page:** browser rows say Add (aria-label "Add to Chrome"), pills and buttons each in one aligned column at every width.
- **Next:** a release of the app (all three fixes and `page.open` live in the app) and extension 0.4.2 to every store after it (STORE.md copy for the new button). Test on a real Windows PC: first video lookup (download, Defender/SmartScreen on yt-dlp.exe, no console flash), two-computer Nearby, Edge popup. Add `NSLocalNetworkUsageDescription` to the macOS Info.plist and consider a Windows Firewall rule for Nearby (port 53317).
- **Known gaps:** helper downloads don't count toward data allowances or speed limits (same as the app's own update download); SECURITY T7 says downloads get quarantine/Zone.Identifier marks, but nothing sets them yet.

### 2026-10-13, Chrome Web Store rejected extension 0.4.0 (extension 0.4.1)

- **Rejected** 2026-10-13, reference "Blue Zinc": "Facilitating unauthorised access to or download of copyrighted content or media, specifically, YouTube." Google says the feature can't come back, so an appeal is pointless.
- **Done:** extension 0.4.1 drops it. The popup no longer reads a page's `<video>`/`<audio>` players, has no "Get this page's video" button, never sends `page.video`/`page.peek`, and has no video-site list; the context menu is on links only. The popup's "This page" keeps file links and feeds. Store copy (`apps/extension/STORE.md`), privacy policy and BROWSER-EXTENSION.md updated; screenshot 2 re-rendered from the real tabbed popup. Videos from pages stay an app-only feature (the app's `page.video` API is unchanged).
- **Next (owner):** upload `apps/extension/.output/fuselaneextension-0.4.1-chrome.zip`, paste the new description from STORE.md, replace screenshot 2, Submit for review. Edge and Firefox listings still carry 0.4.0 with the video button: update them the same way.

### 2026-10-11, night (owner asleep; extension on Edge, Extension page, beta.12)
- **Bug:** Fuselane's extension from the Edge Add-ons store has its own id, which the host manifest didn't allow, so Edge kept every download (owner saw it on another PC). Both store ids are allowed now (BROWSER-EXTENSION.md §2).
- **Extension page in the app** (BROWSER-EXTENSION.md §7): which browsers are here and whether the extension is connected, added, turned off or missing (read from profile files, read-only); Add to <browser> opens that browser at its store page, Turn on at its extensions page; first-run step and a Downloads banner. Where browser downloads go (everything / small files stay / none) is the app's setting; pings carry it to the extension, `handoff.set` brings changes back, and a change made while the app is closed (or before 0.3.0) is kept.
- **Extension 0.3.0:** popup in the app's look (tokens, Geist, Phosphor), Get the app / Open Fuselane cards, Firefox 140+.
- **ClearCraft Labs** as publisher (bundle, winget, Flatpak), Made by in About, site footer and JSON-LD.
- **Tests:** whole chain with the real app (`apps/extension/e2e/app.spec.ts`, opt-in with FUSELANE_DESKTOP): a 3 MB download handed over and SHA-256 checked, plus negatives. Negative CLI run against a hostile server found a raw debug dump in "every network failed" (fixed). CodeRabbit: 3 findings (pending change lost, upgrade overwriting the old switch, size menu), all fixed.
- **Noted, not fixed:** Settings shifts as some settings load (a mouse click can miss; the welcome test now presses Enter). A body cut short with no range support says "en1 got no answer" rather than "the connection dropped".

### 2026-10-10, startup problems (worktree `wt/startup`, not merged)

- **Done:** the app no longer exits silently when it can't open its list. It opens a problem window (`apps/desktop/src-tauri/src/startup.rs`, `StartupProblem.tsx`): a list from a newer Fuselane offers Update now through the normal updater (else fuselane.app and Quit); any other problem shows what to do, Open the folder and Copy details. Typed `core::home::OpenError`; a newer list is refused before anything writes to it; debug builds use `app.fuselane.dev` (and their own API pipe on Windows). Rust tests, Playwright at 1440 and 375 px, Hindi, FAQ entry, beta.11 notes. Checked in the real window on this Mac with a v15 list in a temp `FUSELANE_HOME` (unchanged checksum).
- **Next:** merge to main; after beta.11 ships, check Update now from the problem window against a real newer release.
- **Note:** a debug app shares the single-instance id with the installed app, so while the installed Fuselane runs a debug launch only focuses it (build with `TAURI_CONFIG='{"identifier":"app.fuselane.startuptest"}'` to try one alongside).

### 2026-10-10, evening (owner away; beta.10 finished, waiting for the owner's tag)

- **Built with four agents in git worktrees, merged into main one by one, full gate after each merge, all pushed:**
  - Throttle detection (8.2): a network that collapses while others keep going is benched, its parts handed over, retried every few minutes; the download says so.
  - Proxy per network (8.4): HTTP CONNECT and SOCKS5 with login, pinned to the network, checked on save, plain errors; system proxies ignored (L-66). Probe now retries dropped connections (found by the soak).
  - aria2 push notifications on the WebSocket; feeds can start torrents by themselves (opt-in); Flatpak manifest (`app.fuselane.Fuselane`) and winget manifests with generators; `tools/soak.sh` (3-minute run clean).
  - Hindi (8.8): a small translation layer, 808 strings, a check that fails on a missing one; Settings → Language.
  - Website redesign: the live Fuse Core hero with network switches, a scroll story, a race from measured speeds, real app screens, an illustrated Open Anyway guide (4.2), a user guide with honest limits (9.2), a strict CSP.
- **Built here:** a welcome on the first launch with platform tips (3.8); "Before midnight" hours preset (8.1); popup e2e and web-ext lint in CI (7.8; 0 errors, 0 warnings); Firefox `data_collection_permissions`; magnet links offered on Linux; the real-hardware checklist and results; the launch plan (9.4); shellcheck in the local gate.
- **Checked for real:** the packaged-style app's self-test (download over 2 networks and Nearby, byte-exact); the real window shows the welcome with this Mac's Ethernet and Wi‑Fi; AriaNg 1.3.15 over HTTP and WebSocket.
- **Version:** `chore(release): 0.1.0-beta.10` is on main. Tagging, the release workflow (even a dry run) and site deploys are refused for the agent; steps for the owner are in PENDING.md.

### 2026-10-10, night (owner away; more zero-cost features for beta.10, not released)

- **Built (tested, committed, pushed):**
  - Networks page in three tabs: Setup, Check, Usage.
  - B10.7 Phone page text both ways: a phone without the app sends text to the clipboard and copies text offered to it.
  - 8.7 Remote control for aria2 apps (ADR 0013, `fuselane-rpc` crate, Settings → Other apps, off by default): aria2 JSON-RPC over HTTP and WebSocket with a secret, Host check against DNS rebinding, open sessions closed on a new secret. Checked with the real AriaNg 1.3.15 (HTTP and its default WebSocket): it connects, lists, shows speed and adds links.
  - B10.8 Feeds (Downloads → Feeds): RSS and Atom, words to include or skip, every 15 min to daily, names from titles (podcast hosts call every episode default.mp3), torrent items wait for Open. Checked on real feeds: a 20 MB podcast feed in 10 s, SourceForge file feeds, GitHub's release feed (no files, correctly).
  - 8.3 Metalink: `.meta4`/`.metalink` links add their files with mirrors and SHA-256, as a group; `aria2.addMetalink` too. Checked on a live openSUSE Metalink.
  - Fixed: Settings scrolled sideways at 375 px (the Diagnostics buttons couldn't wrap). Flaky phone-page test fixed.
  - Site source lists the new built-ins (not deployed: goes live with beta.10).
- **Housekeeping:** `target/debug` had grown to 30 GB and filled the disk mid-build; removed (it's rebuildable).
- **Next:** owner reviews beta.10 (demo at localhost:5191) and says release; then publish beta.10, deploy the site, upload extension 0.2.0. Owner: Google Search Console Domain property for fuselane.app.

### 2026-10-10, later (beta.9 published; beta.10 round built, not released)

- **Published:** `v0.1.0-beta.9` (verified: checksums, universal binary, self-test incl. Nearby, feed for 4 platforms, probe unchanged; Homebrew cask, homepage fuselane.app). fuselane.app live; IndexNow accepted. Chrome Web Store listing live (0.1.0); new images, captions and 0.2.0 zip ready in `apps/extension`.
- **Built for beta.10 (tested, committed, pushed; not released):**
  - B10.1 Network check per network (speed via Cloudflare's free endpoint, latency, jitter, bufferbloat grade, DNS), all together, outage log, provider report. Found and fixed: some networks drop the second of two DNS queries, so lookups waited 3 s.
  - B10.2 Text and clipboard between computers (LocalSend-compatible messages; trusted computers copy straight to the clipboard).
  - B10.3 Folders: send a folder as a folder; keep a folder in sync with a trusted computer (one way, nothing deleted). Received paths are cleaned and can't escape the save folder.
  - B10.4 Video from pages with the person's own yt-dlp, downloaded over every network (246 MB 1080p over Wi-Fi + Ethernet in 18.6 s), ffmpeg join, Audio (MP3); the extension's popup hands the page over.
  - B10.5 Data used per network per day, with a 30-day chart.
  - Site: "Built in" section and two FAQ entries (deploy with beta.10).
- **Next:** owner reviews beta.10 in the demo (localhost:5191) and says release; then publish beta.10, deploy the site (`tools/deploy.sh` in the fuselane-site repo), upload extension 0.2.0 with the new images.
- **Waiting on the owner:** Google Search Console (Domain property, Cloudflare verification, submit the sitemap); the Chrome Web Store upload.

### 2026-10-10 (beta.9 round: Send redesign, site on fuselane.app, ten download features)

- **Done (tested, committed; not released):**
  - Send page as a radar (B and C hybrid) with motion: sweep, devices spring in, drop files on a device, transfer beams, progress rings, activity column; receiver Cancel; check words removed. Wide layouts for Networks and Settings; motion on Downloads.
  - Site: served at fuselane.app through Cloudflare Pages (its own private repo, fuselane-site); canonical, FAQPage, breadcrumbs, WebSite data, dated sitemap, 404, headers. GitHub Pages stays for installed apps: its sign-in check and update feed must not move (a custom domain there would redirect the probe and every installed app would see a sign-in page).
  - B9.1–B9.10: do this one now, groups, find files on a page, ready by, the phone only for long downloads, what each network saved, checksums found by themselves, already downloaded, continue on another computer, low battery. Store schema v10–v13.
  - Fixed on the way: receiver cancel could reach the sender as a network error; refused phone-page uploads reset the connection; WebKit sent clicks during a View Transition to the page root (screens now animate with plain CSS).
- **Next:** owner presses Activate for fuselane.app in Cloudflare (Workers & Pages → fuselane → Custom domains); owner reviews the features; then release beta.9 when asked.
- **Blocked:** nothing.

### 2026-10-09 (beta.8 round, from the approved Figma designs)
- Owner approved the Figma designs (local file "Fuselane", built through the local Talk-to-Figma bridge) and asked for all of it in one release. B8.1-B8.12 done, each tested; B8.13 (screenshots, then release) waits on the owner.
- The four reported fixes: speeds add up (torrent speed = sum of its networks; sidebar total labelled), Remove asks in a dialog that waits (torrent files to the Trash), a one-line link box with magnets as a card, updates with size and a progress bar over every network (minisign-verified before install; the live beta.7 package verified after a bonded fetch).
- Downloads: start at a set time, if the name is taken (Ask/Keep both/Replace), open or unpack when done (zip/tar, path-safe, zip-bomb cap), type filter, mirrors (checked for size, ranges and the same bytes; kernel.org CDN + mirror verified: 135 MB, 28 MB from the mirror).
- Torrents: file priorities (tiers through the file selection) and Play while downloading (local stream server: 127.0.0.1, token, loopback Host check). A priority set during the check is applied after it (bug found by the test).
- Nearby (ADR 0012, NEARBY.md): new `fuselane-nearby` crate speaking LocalSend v2; pinned TLS, verified sender fingerprints, four check words, trust, "who can see this computer"; a phone page with a QR code (checked in Chromium and WebKit, both directions byte-exact). The packaged self-test now sends a file with Nearby.

### 2026-10-09 (overnight, owner away)
- **Fuse Send in the app** (6.4b, 6.7, 6.8 and most of 6.5b): a Sends service with its own reachable engine (DHT, UPnP, local discovery), the Send page, the `/s` link page on the site, `fuselane://send/` registered on all three OSes, shares restored after a restart, optional stop after one full copy. End-to-end test: one Fuselane sends 3 MB to another over loopback, byte-exact.
- **Real bug fixed:** HTTP redirects weren't followed at all, so links like GitHub release assets failed with "status 302". Now followed (5 hops, http/https only, cookies and logins dropped on another site). Verified against GitHub: the beta.4 DMG through its 302, split over en0 + en1, SHA-256 matched.
- IDM-style features: a speed limit per download (live), Download later, export/import the list, catch copied download links (opt-in, off by default), logins in links as HTTP Basic, passwords masked in the window.
- Site: Fuse Send band, "small things" grid, Send in the nav, three FAQ answers, and the `/s` page. **Not deployed yet**: it advertises Fuse Send, which ships in the next release.
- Fixed a flaky site test (hero speeds read across frames). BSL-1.0 allowed in cargo-deny (Windows clipboard crates).
- **Fuse Send on a real network:** DHT found the sender but NAT (no UPnP on this router) blocked the connection, and librqbit's local discovery never asks, so a same-LAN receiver could wait 5 minutes. Fixed both ways: the receiver sends BEP 14 searches while looking (found in under a second), and the sender listens on IPv6 too (DHT-only, over IPv6: 4.3 s). Honest copy on the site and in the error message about UPnP/IPv6.
- More: failed downloads retry by themselves (20 s → 60 min, at once when a network returns), Move to Trash for finished files, free-space check before receiving, extension popup lists a page's videos and file links (activeTab + scripting).

### 2026-10-09
- Native-messaging host: the app registers itself with installed browsers on every launch; `fuselane browsers`; e2e with a real Chromium. Chrome Web Store item submitted for review.
- Published `v0.1.0-beta.4`. Fuse Send started: link format (6.1) and encryption (6.2).
- Extension settings page (size, sites, file types, MIME types) with inline validation; Chrome Web Store draft filled, waiting on the publisher email check.
- Fixed: `Store::open` moved a busy (not damaged) database aside, orphaning every job; this was the Linux kill -9 test flake.
- Owner decision: no plans and no hosted services. Cloud uploads dropped and removed; P6 is now Fuse Send, direct peer-to-peer sharing (ADR 0011).

### 2026-10-08 (session 3, evening)
- P5 torrents end to end: engine (SOCKS5 relay per network, path safety, file choice, credit, resume, sharing) and the desktop app (magnet, .torrent, paste, drop, OS Open with as an alternate handler, limits and allowances, sign-in page checks). Real Debian 13.7 download over Ethernet + Wi-Fi verified by SHA-256.
- CI had been red on Linux and Windows for about a dozen pushes (L-124). Causes fixed: the relay split the BitTorrent handshake (L-123), Windows runners' Hyper-V card read as virtual, a list-only add opening peer connections, librqbit's retry backoff after an allowance block, and two backends starting under React StrictMode. All three platforms green again; the release dry run builds all four targets.
- Also: one owner per download (app vs CLI), `--json` for `ls` and `nets`, axe-core accessibility checks in light and dark, torrents following network changes.

### 2026-10-08 (session 3, later)
- Owner granted screen recording and plugged in Ethernet. Native screenshots found L-114 (black ring) and L-115 (Retina pane overflow); both fixed with tests. Real bonded Ethernet + Wi-Fi download verified in the app.

### 2026-10-08 (session 3)
- P3 started: snapshots, shared runner, Tauri service, React UI with the Fuse Core, 32 UI tests in the gate.
- Real downloads exposed L-109 (IPv6 source binding hang, so Happy Eyeballs 2.14 was built), L-110 (429 on the probe) and L-111 (two databases).

### 2026-10-08 (session 2, latest)
- Controller wiring, core store, resume and checksums.
- Bugs found by our own tests: checkpoints lost in-flight bytes (L-107); a validator loop that hung on resume (L-108); a test-server throttle that didn't throttle; a piped check that let a broken build be committed, so `tools/check.sh` now gates every commit.

### 2026-10-08 (session 2, later)
- Built netif, transport (pinning + TLS) and the CLI.
- A real download from proof.ovh.net exposed an If-Range bug: we sent a normalized ETag, so servers returned 200. Fixed, the test server now enforces RFC 9110, and the lesson is L-106.

### 2026-10-08 (session 2, continued)
- Spikes:
  - S2 macOS pinning part 1 (found that iCloud Private Relay relays plain HTTP);
  - S7 Tauri shell on macOS (5.76 MiB app, about 75–80 MB of RAM);
  - S9 Lane Weave, then the owner rejected it as too close to an existing app's diagram → **S9b Fuse Core** (original radial design, approved by the owner on seeing the real window).
- P2 engine built test-first with property tests, attack tests and chaos. Our tests found and fixed three real bugs (L-103 hidden or NBSP names, L-104 transient 403 treated as an expired link, L-105 range overflow).

### 2026-10-08 (session 2)
- Owner decisions: open source (Apache-2.0), personal GitHub, SignPath, **no paid services** → ADR 0009; domain later.
- Added LICENSE/NOTICE, the design system + motion language (`docs/07-design/`), spike S9, and the SessionStart hook (`tools/session-context.sh`) so new sessions open with this status.

### 2026-10-08
- Studied existing open-source download tools in depth: stacks, bug histories, issues, tests, weaknesses.
- Researched competitors, user pain points and current tech (Tauri 2, socket2, librqbit, R2, WXT, signing).
- Named the product **Fuselane** (after rejecting Sangam, Pluro and others).
- Created the repo and wrote the full planning set: vision, parity checklist, features, 100 lessons, architecture + 9 subsystem docs, 8 ADRs, testing strategy, roadmap, steps, workflow, CLAUDE.md.
