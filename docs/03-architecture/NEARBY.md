# Nearby: send to devices on the same network

Status: building in beta.8 (STEPS B8.11, B8.12). Owner-approved design: the Figma file "Fuselane", frames "Send, Nearby", "Nearby, incoming file" and "Phone browser page".

## What it does

Computers and phones on the same network show up on the Send page by themselves. Pick one, pick a file, and it goes straight there: no link, no internet, no account. A new device shows four words on both screens to check before anything is sent; trusting it skips the question next time. A phone without Fuselane scans a QR code and uses a page in its browser.

## Protocol: LocalSend v2

Fuselane speaks the open [LocalSend](https://localsend.org) protocol (v2), so the LocalSend apps on Android, iOS, Windows, macOS and Linux see Fuselane and Fuselane sees them. We implement the protocol from its public description; no LocalSend code is used (ADR 0012).

- **Discovery:** JSON announcements on UDP multicast `224.0.0.167:53317` on every usable network (Wi-Fi, Ethernet; never a phone's USB tether, which has no other devices). A device that hears an announcement answers with `POST /api/localsend/v2/register` to the sender, so both sides list each other. The networks are looked at again every few seconds while Nearby is on: a network that comes after Nearby started (it starts with the app when a computer is trusted, often before Wi-Fi is up), a changed address (another network, a wake from sleep) or a listener stopped by an error gets a fresh listener, so nobody waits for a restart (L-126). Answers to announcements go out on their own task with a 15 s limit, so one slow device can't stop the others being heard.
- **Transfer:** HTTPS on TCP 53317 (the next free port if taken), self-signed certificate. `POST /api/localsend/v2/prepare-upload` (who and what) → the receiver asks the person → `200 {sessionId, files: {id: token}}`, `403` declined, `409` busy. Then `POST /api/localsend/v2/upload?sessionId&fileId&token` with the bytes, and `POST /api/localsend/v2/cancel` to stop.
- **Fingerprint:** SHA-256 of the device's certificate (DER), hex. It is the device's identity.

## Security

- **Identity:** each Fuselane has one key pair and self-signed certificate, made on first use and kept in its data folder. Its fingerprint is what trust is about; names (aliases) are only labels and can collide.
- **Pinning:** when Fuselane sends to a device, the TLS connection must present a certificate whose fingerprint matches the one it announced. A different certificate is refused, so a device on the network can't sit in the middle.
- **Four words:** both Fuselanes derive the same four words from the two fingerprints (SHA-256 of the sorted pair, first four bytes, a 256-word list of short plain words). The receiver shows them in the accept dialog and the sender shows them while it waits. Different words mean someone is in between: decline. LocalSend apps don't show words; Fuselane says the device is unverified.
- **Trust:** accepting with "Trust this device" stores its fingerprint, name and date. A trusted device's files arrive without asking (into the downloads folder, never overwriting). Trusted devices are listed with Forget.
- **Who can see this computer:** *Trusted only* (default): no multicast announcements; Fuselane answers only announcements from trusted fingerprints, and refuses others' requests with 403. *Everyone, 10 minutes*: announces and accepts requests (asking first) from anyone, then falls back to trusted only. Nearby is off entirely until the person opens the Send page once.
- **Limits:** request bodies and JSON are size-capped, at most 1000 files per request, names are cleaned like downloads (no paths, no `..`, no hidden or reserved names), files land in the downloads folder under free names, and a transfer must match the size it announced. One incoming session at a time.

## Phone browser page (B8.12, B11.1)

For phones without an app: Fuselane serves a small page (`crates/nearby/src/phone.html`) over plain HTTP on the LAN at `http://<this computer>:<port>/p/<token>` (a QR code on the Send page). The random token in the link is the permission: only someone who saw the screen can open it. It stops working when the Send page's sharing ends or Fuselane quits, also on connections still open. It is plain HTTP because phones would warn about a self-signed certificate; it never leaves the local network, and it isn't encrypted (the page says so).

**Each phone is its own** (`phones.rs`). Opening the page makes nobody; the page's script `POST`s `/join`, and that phone gets an id and a random key in an `HttpOnly`, `SameSite=Strict` cookie limited to the link's path. The key is what it asks with, and with it it sees its own chat and its own files, never another phone's.

| Request (under `/p/<token>`) | What it does |
|---|---|
| `GET /` | the page (strict CSP, no frames, nothing from elsewhere) |
| `POST /join` `{touch}` | a key for a new phone; the same phone when it has one. 429 at 20 phones that are here |
| `GET /poll?after=N` | its name, its files, what it sent, and messages after number N. Asked every 2.5 s; quiet for 15 s means it left |
| `POST /name` `{name}` | a name typed on the phone ("Arsh's iPhone") |
| `POST /text` | a message, up to 64 KB (413 says so) |
| `POST /upload?name=&batch=&i=&n=&bytes=&as=` | one file of a selection; lands in the downloads folder under a free name. `as` is the page's own id for the file: sent again under it, it isn't saved twice |
| `GET /view/<id>` | the same file to look at in the browser (photos, videos, audio, PDF, plain text; with ranges; never HTML or SVG), sandboxed. Looking isn't saving |
| `GET /file/<id>` | a file offered to this phone; the computer hears when the whole of it was taken |

- **Names:** the browser only says what kind of device it is (iPhone, iPad, Android phone…), so that's the name, numbered when taken. A name typed on the phone makes it "Arsh's iPhone"; a name given on the computer wins. Names are cleaned (no control or direction characters) and short.
- **Removing a phone** ends its key (410) and changes the link and its code. The phones already here stay: an earlier link works only with the key of a phone that came by it.
- **The same phone again:** a code scanner can open another browser, which comes as a new phone. When one that was used has left, and a phone of the same kind comes from the same address, the computer asks "Same phone as Arsh's iPhone?". Only a person's Yes puts them together (`nearby_phone_same`); nothing is merged by itself, because an address and a kind don't prove who is holding the phone and a chat would be shown to them. No is remembered.
- **Not listed:** a phone that came, did nothing and left (a code scanner opens a fresh browser on every scan).
- **Files on the computer** show as tiles. Small pictures of photos and videos are made in the window from `fuselane-file://<row id>` (`nearby_media.rs`: by row id only, photos and videos only). **View** opens a file with its default app; a kind that could run is shown in its folder instead.
- **Limits:** 20 phones, 200 messages and 1 MiB of text per phone; the computer keeps the newest 300 phone texts (1 MiB).
- **Text doesn't touch the clipboard by itself** (B10.7 changed): with several phones chatting, it's copied with the Copy button.
- **On the computer** a transfer row carries `peer` (a phone's id, or a device's fingerprint, only when it was verified) and `group` (one send to every phone), so a chat is never put together by name.

## Not in this round

Sending folders, resuming an interrupted transfer, Bluetooth discovery, and LocalSend's "share via link" reverse mode for desktop apps.
