# 0009. Zero-cost policy: open source, free services only
- Status: Accepted
- Date: 2026-10-08
- Supersedes parts of: VISION "Trustworthy distribution", ADR 0007 (cost assumptions), the signing plan in PLATFORMS/ROADMAP

## Context
The owner's decision (2026-10-08): **open source and no paid services, tools or subscriptions.** (It first chose SignPath for Windows signing; withdrawn 2026-12-01: the publisher users see must be our own name, never SignPath Foundation's.) Several plans assumed paid items: the Apple Developer Program ($99/yr), Microsoft Artifact Signing (about $10/mo), crash-reporting SaaS, a paid domain, store fees.

## Decision

| Need | Free approach |
|---|---|
| Licence | **Apache-2.0** (an OSI licence; it includes a patent grant) |
| Code hosting + CI | GitHub, **personal account, public repo** (Actions minutes are free and unlimited for public repos, including macOS runners). The remote gets created once the owner confirms it should be public. |
| Windows signing | **None** (2026-12-01): unsigned builds, with a SmartScreen guide on the download page. No paid certificate and no third-party publisher name. |
| macOS signing | **No notarization** (that needs a paid Apple Developer account). Builds are **ad-hoc code-signed** (`codesign -s -`, required for Apple Silicon anyway). Install paths, best first: (1) a one-line install script (`curl … \| sh`; files fetched by curl aren't quarantined, so Gatekeeper doesn't block them); (2) our own Homebrew tap; (3) DMG + an illustrated "System Settings → Privacy & Security → Open Anyway" guide. Revisit if donations ever cover the $99. |
| Linux | AppImage/deb/rpm need no signing; release checksums + a free GPG key; Flathub is free |
| Updates | Tauri updater with **minisign** (free) and the feed on GitHub Releases |
| Provenance | GitHub artifact attestations (free for public repos) |
| Crash reporting | **None.** Local rotating logs + a "Copy diagnostics" button only |
| Website | GitHub Pages or Cloudflare Pages (free) on a free subdomain until the owner buys a domain (Q4, later) |
| Sharing files | **No hosted storage at all** ([ADR 0011](0011-fuse-send-p2p.md), 2026-10-09): files go directly from the sender's computer to the receiver's over the public DHT. No plans or quotas, ever. |
| Browser stores | Firefox AMO and Edge Add-ons are free. **The Chrome Web Store has a one-time $5 fee.** It's the only exception and needs the owner's OK in P7; until then Chrome and Brave users can load the unpacked build from the release zip (developer mode), with a guide. |
| Android (P10) | F-Droid (free); Google Play has a one-time $25 fee and needs the owner's OK |
| Dev tools | Only free/open-source tools (Rust, Node, pnpm, Playwright, etc.) |

## Consequences
- macOS users see one Gatekeeper step when they install from the DMG. We lower it with the install script and Homebrew tap, plus an honest, illustrated guide. L-72 now reads: **sign everything we can for free, and never make users type security commands**.
- The vision metric "no security workaround" becomes: **no terminal commands needed; at most one "Open Anyway" click on macOS DMG installs; Windows: one SmartScreen step on the unsigned installer.**
- No hosted backend (ADR 0011): nothing Fuselane runs costs more as users grow.
