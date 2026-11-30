# ADR 0014: Fuselane sets up TetherKit for Android phones on a Mac

- Status: accepted (2026-10-20, owner approved in chat: "auto install and build it, show its licence")

## Context

macOS has no driver for RNDIS, the USB tethering protocol most Android phones use, so an Android phone plugged into a Mac charges but never shows up as a network (NETWORKING.md §7). Until now the welcome only said "it needs a third-party driver such as TetherKit", and people had to find, download and unquarantine it themselves. Pixels from the 6 on (CDC-NCM) work without it; most other phones don't.

[TetherKit](https://github.com/XiaoMiku01/TetherKit) is an open-source (MIT) user-space RNDIS driver for macOS: no kernel extension, no SIP changes. Its app (`TetherKit.app`, about 2 MB) bundles its own libusb and installs a small root helper (a LaunchDaemon) itself, after one admin password prompt. Its release builds are Apple silicon only, need macOS 14 or later, and are ad-hoc signed (not notarized). Its command-line tool needs Homebrew's libusb, so it isn't usable on its own.

The owner asked for it to be set up the way the video helpers are (B10.4b): automatically, with its licence shown.

## Decision

- **Fetched on request, not bundled.** Like yt-dlp (NOTICE), TetherKit is a separate program that each person's computer downloads from the project's own GitHub release. Fuselane's installers don't contain it.
- **Pinned and checked.** One version (0.1.5) at one URL with a pinned SHA-256, downloaded with Fuselane's own engine over every network, checked again before anything is unpacked. A new version is a reviewed code change, never an automatic update: TetherKit is a one-person project and its helper runs as root.
- **Only when asked.** Nothing happens at install time or on its own. On a Mac with Apple silicon and macOS 14+, the welcome's Android tip and the Networks page offer "Set up Android over USB". The button's text says what happens: a 2 MB download, a free open-source tool by another developer, a Mac password prompt from TetherKit, then Connect and Apply in TetherKit.
- **Fuselane never asks for the password and never runs anything as root.** It unpacks `TetherKit.app` into its app-data folder (`<home>/tools/TetherKit.app`) and opens it; TetherKit's own first-run step installs its helper. Fuselane's "no admin rights" stays true for Fuselane itself.
- **Safe unpacking.** Only entries under `TetherKit.app/` are written, through the zip's enclosed names; symlinks are kept (the app's dylibs need them) only when they point at a sibling file in the same folder. The unpacked app must have `Contents/MacOS/TetherKit` and the bundle id `com.tetherkit.app` before it replaces an older copy.
- **A copy the person installed counts.** `/Applications`, `~/Applications` and Homebrew's `opt/tetherkit` are used before Fuselane's own copy, and then nothing is downloaded.
- **Licence shown in full.** The setup panel names the project, its author and its MIT licence and shows the full licence text; NOTICE lists it; Settings, About lists every helper Fuselane can fetch with its licence.
- **Intel Macs and macOS 13** get an honest message (no build for them) and the existing iPhone and Wi-Fi tips, not a button that fails.

## Consequences

- Android phones on most Macs go from "find a driver yourself" to one click plus TetherKit's own Connect and Apply.
- We depend on a small outside project. If its release disappears, the button fails with a plain message and the link to the project; the pin means a changed or tampered file is refused, never run.
- Updating TetherKit is a manual change to the pinned version, hash and size in `tether_kit.rs`, with a real-device check.
- Detecting a plugged-in Android phone automatically (IOKit) is not part of this; it can come later without changing this decision.
