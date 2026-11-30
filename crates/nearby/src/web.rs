//! The phone page (B8.12): for a phone without an app, a small page served
//! over plain HTTP on the local network (phones warn about self-signed
//! certificates). The random token in the link is the permission: only someone
//! who saw the QR code can open it. Each phone that opens it gets its own key (a
//! cookie its scripts can't read), and with it its own chat and files: no phone
//! sees another's. Removing a phone ends its key and changes the link, while the
//! phones already here stay on the link they came by.

use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::body::{Frame, Incoming};
use hyper::{Request, Response, StatusCode};
use tokio::io::AsyncWriteExt;

pub use crate::phones::{Offer, Phone};
use crate::phones::{Phones, Sent, TUNING, Who};

/// What the app hears from the page. `phone` is always the phone's id.
pub trait PageHost: Send + Sync + 'static {
    /// A phone came, came back, or changed its name.
    fn phones(&self) {}
    /// A file from a phone started arriving.
    fn receiving(&self, phone: &str, id: &str, name: &str, size: u64);
    fn progress(&self, id: &str, written: u64);
    /// It arrived (saved at `path`) or didn't (`Err` says why).
    fn received(&self, id: &str, result: Result<PathBuf, String>);
    /// Text typed or pasted on a phone (B10.7).
    fn text(&self, _phone: &str, _text: &str) {}
    /// A phone saved the whole of an offered file.
    fn saved(&self, _offer: &str) {}
    /// The file `id` is one of a selection: its batch token, its 0-based place in
    /// it, and how many files and bytes the whole selection holds (so the app can
    /// show one tile with an overall bar, not one per file).
    fn batch(&self, _id: &str, _batch: &str, _index: u32, _files: u32, _bytes: u64) {}
}

/// The state the app and the page share.
#[derive(Default)]
struct Book {
    phones: Phones,
    /// Every token given out; the last is the link now, the earlier ones work
    /// only for the phones that came by them.
    tokens: Vec<String>,
}

struct Shared<H> {
    book: Arc<Mutex<Book>>,
    /// Turned off: connections still open get nothing more.
    off: Arc<AtomicBool>,
    inbox: PathBuf,
    computer: String,
    /// Uploads the person stopped on this computer; the body loop checks it.
    stopped: Mutex<HashSet<String>>,
    host: Arc<H>,
}

/// A running phone page.
pub struct PhonePage {
    pub addr: SocketAddr,
    book: Arc<Mutex<Book>>,
    off: Arc<AtomicBool>,
    stop: Arc<dyn Fn(&str) + Send + Sync>,
    task: tokio::task::JoinHandle<()>,
}

impl std::fmt::Debug for PhonePage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PhonePage")
            .field("addr", &self.addr)
            .finish_non_exhaustive()
    }
}

impl Drop for PhonePage {
    fn drop(&mut self) {
        // Under the lock: a file being saved right now is either in or refused.
        let book = lock(&self.book);
        self.off.store(true, Ordering::Relaxed);
        drop(book);
        self.task.abort();
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn random_token() -> String {
    let mut b = [0u8; 12];
    let _ = getrandom::fill(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// A free name in `dir`, never overwriting.
fn free_name(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if first.symlink_metadata().is_err() {
        return first;
    }
    (2..100_000)
        .map(|n| dir.join(fuselane_storage::names::numbered(name, n)))
        .find(|p| p.symlink_metadata().is_err())
        .unwrap_or(first)
}

type Body = http_body_util::combinators::BoxBody<Bytes, std::io::Error>;

/// Says no, after a small body is in: closing with bytes unread resets the
/// connection, and the phone would lose the reason. Bounded, for strangers.
async fn refuse(req: Request<Incoming>, code: StatusCode, why: &str) -> Response<Body> {
    let body = http_body_util::Limited::new(req.into_body(), 64 * 1024);
    let _ = tokio::time::timeout(std::time::Duration::from_secs(2), body.collect()).await;
    plain(code, why)
}

fn plain(code: StatusCode, msg: &str) -> Response<Body> {
    let mut r = Response::new(
        Full::new(Bytes::from(msg.to_string()))
            .map_err(|n| match n {})
            .boxed(),
    );
    *r.status_mut() = code;
    r.headers_mut().insert(
        hyper::header::CONTENT_TYPE,
        hyper::header::HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    r
}

fn with_type(body: Vec<u8>, ty: &'static str) -> Response<Body> {
    let mut r = Response::new(Full::new(Bytes::from(body)).map_err(|n| match n {}).boxed());
    let h = r.headers_mut();
    h.insert(
        hyper::header::CONTENT_TYPE,
        hyper::header::HeaderValue::from_static(ty),
    );
    h.insert(
        hyper::header::CACHE_CONTROL,
        hyper::header::HeaderValue::from_static("no-store"),
    );
    h.insert(
        hyper::header::HeaderName::from_static("referrer-policy"),
        hyper::header::HeaderValue::from_static("no-referrer"),
    );
    h.insert(
        hyper::header::HeaderName::from_static("x-content-type-options"),
        hyper::header::HeaderValue::from_static("nosniff"),
    );
    r
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn query(req: &Request<Incoming>) -> HashMap<String, String> {
    url::form_urlencoded::parse(req.uri().query().unwrap_or("").as_bytes())
        .into_owned()
        .collect()
}

/// The phone's key, from its cookie.
fn key(req: &Request<Incoming>) -> Option<String> {
    req.headers()
        .get_all(hyper::header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|c| c.trim().strip_prefix("fuselane="))
        .map(str::to_string)
}

const ENDED: &str = "This page has ended. Scan the code on the computer again.";
const MOVED: &str = "That file was moved or deleted on the computer.";
const REMOVED: &str = "The computer removed this phone. Scan its new code to come back.";

/// What a browser shows by itself, and as what; never anything that can hold a
/// script (HTML, SVG, XML).
fn shown_as(name: &str) -> Option<&'static str> {
    let ext = Path::new(name)
        .extension()?
        .to_string_lossy()
        .to_ascii_lowercase();
    Some(match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "heic" | "heif" => "image/heic",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "m4a" | "aac" => "audio/mp4",
        "wav" => "audio/wav",
        "pdf" => "application/pdf",
        "txt" | "md" | "csv" | "log" => "text/plain; charset=utf-8",
        _ => return None,
    })
}

/// The first and last byte a `Range` header asks for.
fn piece(range: &str, size: u64) -> Option<(u64, u64)> {
    let (a, b) = range.strip_prefix("bytes=")?.split_once('-')?;
    let end = size.checked_sub(1)?;
    let (first, last) = match (a.trim(), b.trim()) {
        ("", n) => (size.saturating_sub(n.parse().ok()?), end),
        (n, "") => (n.parse().ok()?, end),
        (a, b) => (a.parse().ok()?, b.parse::<u64>().ok()?.min(end)),
    };
    (first <= last && first < size).then_some((first, last))
}

/// What the page may say about itself when it joins.
#[derive(serde::Deserialize, Default)]
#[serde(default)]
struct Join {
    name: String,
    touch: bool,
}

/// A small JSON body, or the status and words that say what's wrong with it.
async fn small<T: serde::de::DeserializeOwned>(
    req: Request<Incoming>,
) -> Result<T, (StatusCode, &'static str)> {
    let body = http_body_util::Limited::new(req.into_body(), 4096)
        .collect()
        .await
        .map_err(|_| {
            (
                StatusCode::PAYLOAD_TOO_LARGE,
                "That's too long (4 KB at most).",
            )
        })?;
    serde_json::from_slice(&body.to_bytes())
        .map_err(|_| (StatusCode::BAD_REQUEST, "That request can't be read."))
}

fn json(v: &serde_json::Value) -> Response<Body> {
    with_type(
        serde_json::to_vec(v).unwrap_or_default(),
        "application/json",
    )
}

impl<H: PageHost> Shared<H> {
    async fn handle(
        self: Arc<Self>,
        req: Request<Incoming>,
        from: std::net::IpAddr,
    ) -> Response<Body> {
        let path = req.uri().path().to_string();
        // "/p/<token>" and what follows it.
        let Some((token, rest)) = path.strip_prefix("/p/").map(|r| match r.find('/') {
            Some(i) => (r[..i].to_string(), r[i..].to_string()),
            None => (r.to_string(), String::new()),
        }) else {
            return refuse(req, StatusCode::NOT_FOUND, ENDED).await;
        };
        if self.off.load(Ordering::Relaxed) {
            return refuse(req, StatusCode::NOT_FOUND, ENDED).await;
        }
        let (known, current, who) = {
            let b = lock(&self.book);
            (
                b.tokens.contains(&token),
                b.tokens.last() == Some(&token),
                b.phones.who(key(&req).as_deref()),
            )
        };
        if !known {
            return refuse(req, StatusCode::NOT_FOUND, ENDED).await;
        }
        // A removed phone, on any link it still has. (Scanning the new code
        // gives it a new cookie path, so it comes back as a new phone.)
        if who == Who::Removed && !current {
            return refuse(req, StatusCode::GONE, REMOVED).await;
        }
        // An earlier link is only for the phones that came by it.
        if !current && !matches!(who, Who::Phone(_)) {
            return refuse(req, StatusCode::NOT_FOUND, ENDED).await;
        }
        match (req.method().as_str(), rest.as_str()) {
            ("GET", "" | "/") => {
                let mut r = with_type(self.page(&token).into_bytes(), "text/html; charset=utf-8");
                // Only its own script, talking only to this computer, in no frame.
                r.headers_mut().insert(
                    hyper::header::CONTENT_SECURITY_POLICY,
                    hyper::header::HeaderValue::from_static(
                        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
                         connect-src 'self'; img-src 'self' blob: data:; media-src blob:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
                    ),
                );
                return r;
            }
            ("POST", "/join") => return self.join(req, &token, who, from).await,
            _ => {}
        }
        let Who::Phone(phone) = who else {
            return refuse(req, StatusCode::UNAUTHORIZED, "Open the page first.").await;
        };
        if lock(&self.book).phones.touch(&phone) {
            self.host.phones();
        }
        match (req.method().as_str(), rest.as_str()) {
            ("GET", "/poll") => self.poll(&req, &phone),
            ("GET", r) if r.starts_with("/view/") => {
                let range = req
                    .headers()
                    .get(hyper::header::RANGE)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                self.look(&phone, &r["/view/".len()..], range.as_deref())
                    .await
            }
            ("GET", r) if r.starts_with("/file/") => {
                self.download(&phone, &r["/file/".len()..]).await
            }
            ("POST", "/upload") => self.upload(req, &phone).await,
            ("POST", "/text") => self.take_text(req, &phone).await,
            ("POST", "/name") => {
                let j: Join = match small(req).await {
                    Ok(j) => j,
                    Err((code, why)) => return plain(code, why),
                };
                let name = {
                    let mut b = lock(&self.book);
                    if self.off.load(Ordering::Relaxed) {
                        return plain(StatusCode::NOT_FOUND, ENDED);
                    }
                    b.phones.name(&phone, &j.name)
                };
                let Some(name) = name else {
                    return plain(StatusCode::GONE, REMOVED);
                };
                self.host.phones();
                json(&serde_json::json!({ "name": name }))
            }
            _ => refuse(req, StatusCode::NOT_FOUND, "Not found").await,
        }
    }

    /// A phone opened the page: it gets its key, or keeps the one it has.
    async fn join(
        &self,
        req: Request<Incoming>,
        token: &str,
        who: Who,
        from: std::net::IpAddr,
    ) -> Response<Body> {
        let agent = req
            .headers()
            .get(hyper::header::USER_AGENT)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_string();
        let j: Join = match small(req).await {
            Ok(j) => j,
            Err((code, why)) => return plain(code, why),
        };
        if let Who::Phone(id) = who {
            lock(&self.book).phones.touch(&id);
            let Some(name) = lock(&self.book).phones.label_of(&id) else {
                return plain(StatusCode::GONE, REMOVED);
            };
            self.host.phones();
            let model = lock(&self.book).phones.model_of(&id);
            return json(&serde_json::json!({ "name": name, "model": model, "new": false }));
        }
        let (id, secret) = (format!("ph-{}", random_token()), random_token());
        let model = crate::phones::model(&agent, j.touch);
        let name = {
            let mut b = lock(&self.book);
            // The link may have changed, or ended, while the request came in.
            if self.off.load(Ordering::Relaxed)
                || b.tokens.last().map(String::as_str) != Some(token)
            {
                return plain(StatusCode::NOT_FOUND, ENDED);
            }
            if !b
                .phones
                .join(id.clone(), secret.clone(), model, &j.name, Some(from))
            {
                drop(b);
                let mut r = plain(
                    StatusCode::TOO_MANY_REQUESTS,
                    &format!(
                        "{} phones are connected already. Close the page on one, then try again.",
                        TUNING.phones
                    ),
                );
                r.headers_mut().insert(
                    hyper::header::RETRY_AFTER,
                    hyper::header::HeaderValue::from_static("15"),
                );
                return r;
            }
            b.phones.label_of(&id)
        };
        self.host.phones();
        let mut r = json(&serde_json::json!({ "name": name, "model": model, "new": true }));
        if let Ok(v) = hyper::header::HeaderValue::from_str(&format!(
            "fuselane={secret}; Path=/p/{token}; HttpOnly; SameSite=Strict"
        )) {
            r.headers_mut().insert(hyper::header::SET_COOKIE, v);
        }
        r
    }

    /// Everything the page shows: its name, its files, and messages after `after`.
    fn poll(&self, req: &Request<Incoming>, phone: &str) -> Response<Body> {
        let after = query(req)
            .get("after")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        let b = lock(&self.book);
        if b.phones.label_of(phone).is_none() {
            return plain(StatusCode::GONE, REMOVED);
        }
        let files: Vec<serde_json::Value> = b
            .phones
            .offers(phone)
            .iter()
            .map(|o| serde_json::json!({"id": o.id, "name": o.name, "size": o.size}))
            .collect();
        json(&serde_json::json!({
            "name": b.phones.label_of(phone),
            "model": b.phones.model_of(phone),
            "chat": b.phones.chat_of(phone),
            "files": files,
            "sent": b.phones.sent_by(phone),
            "messages": b.phones.messages(phone, after),
        }))
    }

    /// Whether a file being sent may go on.
    fn while_offered(&self, phone: &str, offer: &str) -> Box<dyn Fn() -> bool + Send + Sync> {
        let (book, off) = (self.book.clone(), self.off.clone());
        let (phone, id) = (phone.to_string(), offer.to_string());
        Box::new(move || !off.load(Ordering::Relaxed) && lock(&book).phones.has_offer(&phone, &id))
    }

    /// An offered file to look at in the browser: only kinds a browser shows by
    /// itself, never a page or anything with a script in it. Players ask for pieces.
    async fn look(&self, phone: &str, id: &str, range: Option<&str>) -> Response<Body> {
        let offer = lock(&self.book)
            .phones
            .offers(phone)
            .into_iter()
            .find(|o| o.id == id);
        let Some(o) = offer else {
            return plain(StatusCode::NOT_FOUND, "That file isn't offered anymore.");
        };
        let Some(kind) = shown_as(&o.name) else {
            return plain(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "A browser can't show this kind of file. Save it instead.",
            );
        };
        let Ok(mut file) = tokio::fs::File::open(&o.path).await else {
            return plain(StatusCode::GONE, MOVED);
        };
        // What was offered, like a download: not what the file grew into since.
        let size = match file.metadata().await {
            Ok(m) if m.is_file() && m.len() >= o.size => o.size,
            _ => return plain(StatusCode::GONE, MOVED),
        };
        let piece = range.map(|r| piece(r, size));
        let (first, left) = match piece {
            None => (0, size),
            Some(Some((a, b))) => (a, b - a + 1),
            Some(None) => {
                let mut r = plain(StatusCode::RANGE_NOT_SATISFIABLE, "Not in this file.");
                if let Ok(v) = hyper::header::HeaderValue::from_str(&format!("bytes */{size}")) {
                    r.headers_mut().insert(hyper::header::CONTENT_RANGE, v);
                }
                return r;
            }
        };
        if tokio::io::AsyncSeekExt::seek(&mut file, std::io::SeekFrom::Start(first))
            .await
            .is_err()
        {
            return plain(StatusCode::GONE, MOVED);
        }
        let mut r = Response::new(
            FileOut {
                file: tokio::io::AsyncReadExt::take(file, left),
                buf: Vec::new(),
                left,
                allowed: self.while_offered(phone, &o.id),
                done: None,
            }
            .boxed(),
        );
        let mut set = |k: hyper::header::HeaderName, v: &str| {
            if let Ok(v) = hyper::header::HeaderValue::from_str(v) {
                r.headers_mut().insert(k, v);
            }
        };
        use hyper::header as h;
        set(h::CONTENT_TYPE, kind);
        set(h::CONTENT_LENGTH, &left.to_string());
        set(h::ACCEPT_RANGES, "bytes");
        set(h::CACHE_CONTROL, "no-store");
        set(h::X_CONTENT_TYPE_OPTIONS, "nosniff");
        set(h::REFERRER_POLICY, "no-referrer");
        set(h::CONTENT_DISPOSITION, "inline");
        // A PDF's viewer is the browser's own and doesn't work in a sandbox.
        if kind != "application/pdf" {
            set(
                h::CONTENT_SECURITY_POLICY,
                "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
            );
        }
        if piece.is_some() {
            set(
                h::CONTENT_RANGE,
                &format!("bytes {first}-{}/{size}", first + left.saturating_sub(1)),
            );
            *r.status_mut() = StatusCode::PARTIAL_CONTENT;
        }
        r
    }

    async fn download(&self, phone: &str, id: &str) -> Response<Body> {
        let offer = lock(&self.book)
            .phones
            .offers(phone)
            .into_iter()
            .find(|o| o.id == id);
        let Some(o) = offer else {
            return plain(StatusCode::NOT_FOUND, "That file isn't offered anymore.");
        };
        let Ok(file) = tokio::fs::File::open(&o.path).await else {
            return plain(StatusCode::GONE, MOVED);
        };
        // An empty file's body is never asked for, so it's saved right away.
        if o.size == 0 {
            self.host.saved(&o.id);
        }
        // Streamed in 256 KB pieces; the length is the size it was offered with.
        let mut r = Response::new(
            FileOut {
                file: tokio::io::AsyncReadExt::take(file, o.size),
                buf: Vec::new(),
                left: o.size,
                allowed: self.while_offered(phone, &o.id),
                done: Some(Box::new({
                    let (host, id) = (self.host.clone(), o.id.clone());
                    move || host.saved(&id)
                })),
            }
            .boxed(),
        );
        let h = r.headers_mut();
        h.insert(
            hyper::header::CONTENT_TYPE,
            hyper::header::HeaderValue::from_static("application/octet-stream"),
        );
        if let Ok(v) = hyper::header::HeaderValue::from_str(&o.size.to_string()) {
            h.insert(hyper::header::CONTENT_LENGTH, v);
        }
        let ascii: String = o
            .name
            .chars()
            .map(|c| {
                if c.is_ascii_graphic() && c != '"' && c != '\\' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let encoded: String = url::form_urlencoded::byte_serialize(o.name.as_bytes()).collect();
        if let Ok(v) = hyper::header::HeaderValue::from_str(&format!(
            "attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}"
        )) {
            h.insert(hyper::header::CONTENT_DISPOSITION, v);
        }
        r
    }

    /// Text from the phone: up to [`crate::proto::MAX_TEXT`], as plain UTF-8.
    async fn take_text(&self, req: Request<Incoming>, phone: &str) -> Response<Body> {
        let sent_as = query(&req)
            .remove("id")
            .filter(|v| !v.is_empty() && v.len() <= 64);
        let too_big = || {
            plain(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Text up to 64 KB can be sent this way. Send longer text as a file.",
            )
        };
        let said = req
            .headers()
            .get(hyper::header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<usize>().ok());
        if said.is_some_and(|n| n > crate::proto::MAX_TEXT) {
            // Read it first (as uploads do), so the phone sees why, not a reset.
            let _ = http_body_util::Limited::new(req.into_body(), 1 << 20)
                .collect()
                .await;
            return too_big();
        }
        let Ok(body) = http_body_util::Limited::new(req.into_body(), crate::proto::MAX_TEXT)
            .collect()
            .await
        else {
            return too_big();
        };
        let Ok(text) = String::from_utf8(body.to_bytes().to_vec()) else {
            return plain(StatusCode::BAD_REQUEST, "That isn't text.");
        };
        if text.trim().is_empty() {
            return plain(StatusCode::BAD_REQUEST, "There's no text to send.");
        }
        let said = {
            let mut b = lock(&self.book);
            if self.off.load(Ordering::Relaxed) {
                return plain(StatusCode::NOT_FOUND, ENDED);
            }
            let phone = b.phones.now(phone);
            b.phones
                .hear(&phone, &text, sent_as.as_deref())
                .map(|(m, new)| (m, new, phone))
        };
        let Some((m, new, phone)) = said else {
            return plain(StatusCode::GONE, REMOVED);
        };
        if new {
            self.host.text(&phone, &text);
        }
        json(&serde_json::json!(m))
    }

    async fn upload(&self, req: Request<Incoming>, phone: &str) -> Response<Body> {
        let q = query(&req);
        let name = q.get("name").map(String::as_str).unwrap_or("");
        let last = name.rsplit(['/', '\\']).next().unwrap_or("").trim();
        let clean = fuselane_storage::names::sanitize(last);
        if last.is_empty() || last.starts_with('.') || clean.is_empty() {
            // Read a small body first: closing with it unread resets the
            // connection, and the browser would show that instead of the reason.
            let _ = http_body_util::Limited::new(req.into_body(), 1 << 20)
                .collect()
                .await;
            return plain(StatusCode::BAD_REQUEST, "That file name can't be used.");
        }
        let Some(size) = req
            .headers()
            .get(hyper::header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse::<u64>().ok())
        else {
            return plain(StatusCode::LENGTH_REQUIRED, "The file's size is missing.");
        };
        let sent_as = q
            .get("as")
            .filter(|v| !v.is_empty() && v.len() <= 64)
            .cloned();
        // It came before and only the answer got lost: not saved a second time.
        // (The page asks first; this is for one that couldn't.)
        let came = sent_as.as_deref().and_then(|a| {
            let b = lock(&self.book);
            b.phones.came_as(&b.phones.now(phone), a)
        });
        if let Some(came) = came {
            let _ = http_body_util::Limited::new(req.into_body(), 1 << 20)
                .collect()
                .await;
            return json(&serde_json::json!(came));
        }
        // With the phone's id: two phones can't share (or stop) a selection.
        let batch = q
            .get("batch")
            .filter(|b| !b.is_empty() && b.len() <= 64)
            .map(|b| format!("{phone}:{b}"));
        // The person cancelled this whole selection: files the phone has not
        // started yet must not begin (they would reopen the tile).
        if batch.as_ref().is_some_and(|b| {
            self.stopped
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .contains(b)
        }) {
            let _ = http_body_util::Limited::new(req.into_body(), 1 << 20)
                .collect()
                .await;
            return plain(
                StatusCode::CONFLICT,
                "The computer cancelled this transfer.",
            );
        }
        let id = random_token();
        self.host.receiving(phone, &id, &clean, size);
        if let Some(b) = &batch {
            let num = |k: &str| q.get(k).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
            let files = num("n").clamp(1, u32::MAX as u64) as u32;
            let index = (num("i") as u32).min(files - 1);
            self.host.batch(&id, b, index, files, num("bytes"));
        }
        let part = self
            .inbox
            .join(format!(".{clean}.{}.fuselane-part", &id[..8]));
        let result = self.receive(req, &part, size, &id, phone).await;
        match result {
            Ok(()) => {
                let mut twice = None;
                // Saved only if the phone is still here, decided together with
                // Remove and Stop (they take the same lock).
                let saved = {
                    let mut b = lock(&self.book);
                    let mut stopped = lock(&self.stopped);
                    let phone = b.phones.now(phone);
                    if self.off.load(Ordering::Relaxed) || b.phones.label_of(&phone).is_none() {
                        Err((StatusCode::GONE, REMOVED))
                    } else if stopped.remove(&id)
                        || batch.as_ref().is_some_and(|b| stopped.contains(b))
                    {
                        // Cancelled while the last of it was written.
                        Err((StatusCode::BAD_REQUEST, "The computer stopped this file."))
                    } else if let Some(came) =
                        sent_as.as_deref().and_then(|a| b.phones.came_as(&phone, a))
                    {
                        // The same file came another way meanwhile.
                        twice = Some(came);
                        Err((StatusCode::OK, ""))
                    } else {
                        let target = free_name(&self.inbox, &clean);
                        Ok(std::fs::rename(&part, &target).map(|()| {
                            let name = target
                                .file_name()
                                .map(|n| n.to_string_lossy().into_owned())
                                .unwrap_or_default();
                            let sent = Sent {
                                id: id.clone(),
                                name,
                                size,
                                sent_as,
                            };
                            b.phones.sent(&phone, sent.clone());
                            (target, sent)
                        }))
                    }
                };
                match saved {
                    Ok(Ok((target, sent))) => {
                        let said = json(&serde_json::json!(sent));
                        self.host.received(&id, Ok(target));
                        said
                    }
                    Ok(Err(e)) => {
                        let _ = std::fs::remove_file(&part);
                        self.host
                            .received(&id, Err(format!("couldn't save it ({e})")));
                        plain(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "The computer couldn't save it.",
                        )
                    }
                    Err((code, why)) => {
                        let _ = std::fs::remove_file(&part);
                        self.host.received(&id, Err("cancelled".into()));
                        match twice {
                            Some(came) => json(&serde_json::json!(came)),
                            None => plain(code, why),
                        }
                    }
                }
            }
            Err(why) => {
                let _ = std::fs::remove_file(&part);
                self.host.received(&id, Err(why.clone()));
                let said = if why == "cancelled" {
                    "The computer stopped this file."
                } else {
                    why.as_str()
                };
                plain(StatusCode::BAD_REQUEST, said)
            }
        }
    }

    async fn receive(
        &self,
        req: Request<Incoming>,
        part: &Path,
        size: u64,
        id: &str,
        phone: &str,
    ) -> Result<(), String> {
        let mut out = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(part)
            .await
            .map_err(|e| format!("couldn't write it ({e})"))?;
        let mut body = req.into_body();
        let mut written = 0u64;
        let mut last = 0u64;
        while let Some(frame) = tokio::time::timeout(Duration::from_secs(60), body.frame())
            .await
            .map_err(|_| "the phone stopped sending".to_string())?
        {
            if self
                .stopped
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(id)
            {
                return Err("cancelled".into());
            }
            let frame = frame.map_err(|_| "the connection dropped".to_string())?;
            let Ok(data) = frame.into_data() else {
                continue;
            };
            written += data.len() as u64;
            if written > size {
                return Err("it was bigger than it said".into());
            }
            out.write_all(&data)
                .await
                .map_err(|e| format!("couldn't write it ({e})"))?;
            if written - last >= 256 * 1024 {
                last = written;
                // A phone busy sending is here, and a removed one stops.
                let mut b = lock(&self.book);
                let phone = b.phones.now(phone);
                if b.phones.label_of(&phone).is_none() || self.off.load(Ordering::Relaxed) {
                    return Err("cancelled".into());
                }
                b.phones.touch(&phone);
                drop(b);
                self.host.progress(id, written);
            }
        }
        if written != size {
            return Err("it didn't arrive in full".into());
        }
        out.sync_all().await.map_err(|e| e.to_string())?;
        Ok(())
    }

    fn page(&self, token: &str) -> String {
        // The link first: a computer's name may hold anything.
        PAGE.replace("{{base}}", &format!("/p/{token}"))
            .replace("{{computer}}", &escape(&self.computer))
    }
}

/// A file sent to the phone in 256 KB pieces.
struct FileOut {
    file: tokio::io::Take<tokio::fs::File>,
    buf: Vec<u8>,
    /// Bytes still to go, and who hears when the last one was handed over.
    left: u64,
    /// Asked before each piece: the page is on, and the file still this phone's.
    allowed: Box<dyn Fn() -> bool + Send + Sync>,
    done: Option<Box<dyn FnOnce() + Send + Sync>>,
}

impl hyper::body::Body for FileOut {
    type Data = Bytes;
    type Error = std::io::Error;

    fn poll_frame(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<Frame<Bytes>, std::io::Error>>> {
        use std::task::Poll;
        let me = &mut *self;
        if !(me.allowed)() {
            return Poll::Ready(Some(Err(std::io::Error::other("not offered anymore"))));
        }
        me.buf.resize(256 * 1024, 0);
        let mut rb = tokio::io::ReadBuf::new(&mut me.buf);
        match tokio::io::AsyncRead::poll_read(std::pin::Pin::new(&mut me.file), cx, &mut rb) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Err(e)) => Poll::Ready(Some(Err(e))),
            Poll::Ready(Ok(())) if rb.filled().is_empty() => Poll::Ready(None),
            Poll::Ready(Ok(())) => {
                let data = Bytes::copy_from_slice(rb.filled());
                me.left = me.left.saturating_sub(data.len() as u64);
                if me.left == 0
                    && let Some(done) = me.done.take()
                {
                    done();
                }
                Poll::Ready(Some(Ok(Frame::data(data))))
            }
        }
    }
}

impl PhonePage {
    /// Starts the page on every IPv4 address, on a free port.
    pub async fn start<H: PageHost>(
        host: Arc<H>,
        inbox: PathBuf,
        computer: String,
    ) -> std::io::Result<PhonePage> {
        let listener = tokio::net::TcpListener::bind(("0.0.0.0", 0)).await?;
        let addr = listener.local_addr()?;
        let book = Arc::new(Mutex::new(Book {
            phones: Phones::default(),
            tokens: vec![random_token()],
        }));
        let off = Arc::new(AtomicBool::new(false));
        let shared = Arc::new(Shared {
            book: book.clone(),
            off: off.clone(),
            inbox,
            computer,
            stopped: Mutex::new(HashSet::new()),
            host,
        });
        let stop = {
            let shared = shared.clone();
            Arc::new(move |id: &str| {
                shared
                    .stopped
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .insert(id.to_string());
            }) as Arc<dyn Fn(&str) + Send + Sync>
        };
        let task = tokio::spawn(async move {
            while let Ok((tcp, peer)) = listener.accept().await {
                let shared = shared.clone();
                tokio::spawn(async move {
                    let svc = hyper::service::service_fn(move |req| {
                        let shared = shared.clone();
                        async move {
                            Ok::<_, std::convert::Infallible>(shared.handle(req, peer.ip()).await)
                        }
                    });
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(hyper_util::rt::TokioIo::new(tcp), svc)
                        .await;
                });
            }
        });
        Ok(PhonePage {
            addr,
            book,
            off,
            stop,
            task,
        })
    }

    /// The link for `ip` (this computer's address on the phone's network).
    pub fn url(&self, ip: std::net::Ipv4Addr) -> String {
        format!("http://{ip}:{}/p/{}", self.addr.port(), self.token())
    }

    /// The token in the link now.
    pub fn token(&self) -> String {
        lock(&self.book).tokens.last().cloned().unwrap_or_default()
    }

    /// Every phone that opened the page.
    pub fn phones(&self) -> Vec<Phone> {
        lock(&self.book).phones.list()
    }

    /// Names a phone on the computer. `None` when the name is blank or it's gone.
    pub fn rename(&self, phone: &str, name: &str) -> Option<String> {
        lock(&self.book).phones.rename(phone, name)
    }

    /// Puts a phone that left together with one that came back as another (a scan
    /// opens a fresh browser). Only when it may be it (`Phone::maybe`).
    pub fn merge(&self, phone: &str, old: &str) -> bool {
        lock(&self.book).phones.merge(phone, old)
    }

    /// They are two phones: not asked again.
    pub fn different(&self, phone: &str, old: &str) -> bool {
        lock(&self.book).phones.different(phone, old)
    }

    /// Takes a phone off the page and changes the link, so it can't come back by
    /// the one it has. The other phones stay.
    pub fn remove(&self, phone: &str) -> bool {
        let mut b = lock(&self.book);
        let gone = b.phones.remove(phone);
        if gone {
            b.tokens.push(random_token());
        }
        gone
    }

    /// Offers a file to one phone. False when it's gone.
    pub fn offer(&self, phone: &str, offer: Offer) -> bool {
        lock(&self.book).phones.offer(phone, offer)
    }

    /// Takes an offered file back.
    pub fn unoffer(&self, offer: &str) {
        lock(&self.book).phones.unoffer(offer);
    }

    /// Stops the upload `id` from the computer's side: its body is dropped and
    /// the phone is told it was cancelled.
    pub fn cancel(&self, id: &str) {
        (self.stop)(id);
    }

    /// Puts a message in a phone's chat. False when it's gone.
    pub fn say(&self, phone: &str, text: &str) -> bool {
        lock(&self.book).phones.say(phone, "pc", text).is_some()
    }
}

/// The page itself: no external resources, works offline, light and dark.
const PAGE: &str = include_str!("phone.html");
