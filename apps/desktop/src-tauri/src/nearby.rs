//! Nearby in the app (B8.11, docs/03-architecture/NEARBY.md): who is on the
//! network, who may see this computer, trusted devices, asking before files
//! arrive, and sending. The protocol itself is in `fuselane-nearby`.

pub mod folders;
pub mod sync;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use fuselane_nearby::server::{Decision, Ended, Host};
use fuselane_nearby::{
    DeviceInfo, Discovery, Identity, Outgoing, PrepareUpload, SendError, Server, Target,
};
use serde::{Deserialize, Serialize};

use crate::service::{Emit, UiError, UiEvent};

/// How long "Everyone" lasts before it falls back to trusted devices only.
pub const EVERYONE_FOR: Duration = Duration::from_secs(10 * 60);
/// Devices not heard from for this long leave the list.
const FORGET_AFTER: Duration = Duration::from_secs(10 * 60);
/// Most devices listed at once. Announcements are unauthenticated LAN packets,
/// so a flood of made-up devices must not grow the list (and every publish)
/// without end; the stalest untrusted entry gives way.
const MAX_DEVICES: usize = 256;
/// A trusted device heard this recently keeps its address: a packet from
/// elsewhere claiming its fingerprint is ignored (a real move shows up once
/// this has passed).
const KEEP_TRUSTED_ADDRESS: Duration = Duration::from_secs(60);

/// A device on the network, as the window shows it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub fingerprint: String,
    pub alias: String,
    /// mobile | desktop | web | headless | server
    pub kind: String,
    /// "Fuselane", "Windows", "Samsung"… as it says.
    pub model: Option<String>,
    pub trusted: bool,
    /// Another Fuselane.
    pub fuselane: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Trusted {
    pub fingerprint: String,
    pub alias: String,
    /// When it was trusted (yyyy-mm-dd).
    pub since: String,
}

/// Someone asking to send files here, waiting for an answer.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RequestView {
    pub id: u64,
    pub alias: String,
    pub kind: String,
    pub model: Option<String>,
    pub files: Vec<String>,
    pub total: u64,
    /// Its identity was checked by connecting back to it.
    pub verified: bool,
    /// When it's a text message rather than files, the text (B10.2).
    pub text: Option<String>,
}

/// A transfer to or from a device.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TransferView {
    pub id: String,
    /// "out" or "in"
    pub direction: &'static str,
    pub device: String,
    pub name: String,
    pub size: u64,
    pub done: u64,
    /// asking | sending | receiving | done | declined | failed | cancelled
    pub state: &'static str,
    pub error: Option<String>,
    /// Where a received file was saved, or the one file that was sent.
    pub path: Option<String>,
    /// A text message instead of a file (B10.2): what it says.
    pub text: Option<String>,
    /// When it appeared: later is newer. Orders the list (newest selection on
    /// top) and never changes, so rows don't jump as progress updates.
    pub seq: u64,
    /// The selection this file belongs to (a phone sending many files at once);
    /// the UI shows one tile for all of them.
    pub batch: Option<String>,
    /// Its 0-based place in the selection.
    pub batch_index: u32,
    /// How many files and bytes the whole selection holds.
    pub batch_files: u32,
    pub batch_bytes: u64,
    /// Whose it is, when that's certain: a device's fingerprint (checked, for what
    /// arrives) or a phone's id. Its chat and files go by this, never by a name.
    pub peer: Option<String>,
    /// Sent to every phone at once: the same for each phone's row.
    pub group: Option<String>,
    /// When it happened, in milliseconds since 1970.
    pub at: u64,
}

/// Puts transfers in list order: the newest selection first, and inside one
/// selection the order it was picked in. A file with no batch is a selection of
/// one. Incoming sessions live in a hash map, so without this their order was
/// random and a second batch landed among the first one's rows.
pub fn order(transfers: &mut [TransferView]) {
    let mut first: HashMap<String, u64> = HashMap::new();
    let key = |t: &TransferView| t.batch.clone().unwrap_or_else(|| t.id.clone());
    for t in transfers.iter() {
        let e = first.entry(key(t)).or_insert(t.seq);
        *e = (*e).min(t.seq);
    }
    transfers.sort_by(|a, b| {
        let (ka, kb) = (key(a), key(b));
        first[&kb]
            .cmp(&first[&ka])
            .then_with(|| ka.cmp(&kb))
            .then(a.batch_index.cmp(&b.batch_index))
            .then(a.seq.cmp(&b.seq))
            .then_with(|| a.id.cmp(&b.id))
    });
}

/// A phone on the phone page.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PhoneDevice {
    pub id: String,
    pub name: String,
    /// phone | tablet | computer
    pub kind: &'static str,
    /// iPhone, iPad, Android phone…
    pub model: &'static str,
    /// Seconds since it left; None while it's here.
    pub left: Option<u64>,
    /// A phone that left and may be this one: the person is asked.
    pub maybe: Option<String>,
}

/// The phone page while it's on (B8.12).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PhoneView {
    pub url: String,
    /// The link as a QR code (SVG).
    pub qr: String,
    /// Every phone that scanned it, each with its own chat and files.
    pub phones: Vec<PhoneDevice>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NearbyView {
    pub on: bool,
    pub me: String,
    /// Seconds left of "Everyone"; None when only trusted devices can see this.
    pub everyone_for: Option<u64>,
    pub devices: Vec<DeviceView>,
    pub trusted: Vec<Trusted>,
    pub transfers: Vec<TransferView>,
    pub request: Option<RequestView>,
    /// Why Nearby isn't working, when it isn't.
    pub problem: Option<String>,
    pub phone: Option<PhoneView>,
    /// Folders kept in sync with trusted computers (B10.3).
    pub syncs: Vec<sync::SyncView>,
}

struct Seen {
    info: DeviceInfo,
    addr: SocketAddr,
    at: Instant,
}

struct Pending {
    view: RequestView,
    answer: tokio::sync::oneshot::Sender<(bool, bool)>,
    fingerprint: Option<String>,
}

struct Out {
    view: TransferView,
    sent: Arc<AtomicU64>,
    cancel: Arc<AtomicBool>,
}

/// The source of local IPv4 addresses Nearby listens on.
pub type Addrs = Arc<dyn Fn() -> Vec<Ipv4Addr> + Send + Sync>;

pub struct Nearby {
    state_dir: PathBuf,
    inbox: PathBuf,
    store: Arc<fuselane_core::Store>,
    addrs: Addrs,
    emit: Emit,
    identity: Mutex<Option<Identity>>,
    server: tokio::sync::Mutex<Option<Server>>,
    discovery: tokio::sync::Mutex<Option<Arc<Discovery>>>,
    /// The addresses the discovery listener was set up for, and the task that
    /// listens. Both are checked every tick: a new or changed network (Wi-Fi
    /// joined after launch, a wake from sleep) or a listener that stopped gets a
    /// fresh one, instead of hearing nothing until the app restarts.
    discovery_on: Mutex<Option<Vec<Ipv4Addr>>>,
    listener: Mutex<Option<tokio::task::JoinHandle<()>>>,
    /// One check at a time (the tick and an opening Send page can meet).
    refreshing: tokio::sync::Mutex<()>,
    /// One start at a time (the app's own start for trusted computers and the
    /// Send page opening can meet; two would each start a receiver).
    starting: tokio::sync::Mutex<()>,
    port: AtomicU64,
    everyone_until: Mutex<Option<Instant>>,
    devices: Mutex<HashMap<String, Seen>>,
    trusted: Mutex<Vec<Trusted>>,
    pending: Mutex<Option<Pending>>,
    next_request: AtomicU64,
    /// Hands out each transfer's list position (see `TransferView::seq`).
    seq: AtomicU64,
    outgoing: Mutex<Vec<Out>>,
    incoming: Mutex<HashMap<String, TransferView>>,
    problem: Mutex<Option<String>>,
    /// The discovery port (tests use their own).
    discovery_port: u16,
    alias: String,
    phone: tokio::sync::Mutex<Option<fuselane_nearby::web::PhonePage>>,
    phone_view: Mutex<Option<PhoneView>>,
    /// What went to phones: messages, and files put up for them to save.
    to_phones: Mutex<Vec<TransferView>>,
    /// The address the phone page's link uses.
    phone_ip: Mutex<Option<Ipv4Addr>>,
    /// Who the incoming transfer being accepted is from, when that was checked.
    accepted_from: Mutex<Option<String>>,
    /// Files saved per incoming session, and who hears about them once it's done
    /// (a download handed over from another Fuselane, B9.9).
    received: Mutex<HashMap<String, Vec<PathBuf>>>,
    on_received: Mutex<Option<Received>>,
    /// Puts received text on the clipboard (set by the app), and whether the
    /// message now arriving came from a verified, trusted computer.
    on_text: Mutex<Option<OnText>>,
    auto_copy: std::sync::atomic::AtomicBool,
    /// Folders kept in sync (B10.3), how each is doing, and the round's pacing.
    syncs: Mutex<Vec<sync::SyncJob>>,
    sync_status: Mutex<HashMap<u64, sync::Status>>,
    sync_busy: AtomicBool,
    sync_last: Mutex<Option<Instant>>,
    /// Hand-offs arriving (REVIEW-2026-10-11 C): which packs are expected, and
    /// where their bytes go (set by the app).
    packs: Mutex<Option<Packs>>,
    /// When receiving progress was last shown (it's shown a few times a second).
    progress_shown: Mutex<Option<Instant>>,
}

/// Where an expected hand-off pack's bytes go, by its file name.
pub type PackSinkFn = Arc<dyn Fn(&str) -> Option<Box<dyn fuselane_nearby::Sink>> + Send + Sync>;

/// The app's side of hand-off packs: is this file expected, and where do its
/// bytes go.
#[derive(Clone)]
pub struct Packs {
    pub expected: Arc<dyn Fn(&str) -> bool + Send + Sync>,
    pub sink: PackSinkFn,
}

/// Called with a received text message: who from, the text, and whether it may
/// go straight to the clipboard (a trusted computer).
pub type OnText = Arc<dyn Fn(&str, &str, bool) + Send + Sync>;

/// Called with the files of a finished incoming transfer.
pub type Received = Arc<dyn Fn(Vec<PathBuf>) + Send + Sync>;

impl std::fmt::Debug for Nearby {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Nearby")
            .field("alias", &self.alias)
            .finish_non_exhaustive()
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn err(code: &'static str, message: impl Into<String>, hint: Option<&str>) -> UiError {
    UiError {
        code,
        message: message.into(),
        hint: hint.map(str::to_string),
    }
}

/// This computer's name as people know it ("Arsh's MacBook Pro").
pub fn computer_name() -> String {
    #[cfg(target_os = "macos")]
    if let Ok(o) = std::process::Command::new("scutil")
        .args(["--get", "ComputerName"])
        .output()
        && o.status.success()
    {
        let n = String::from_utf8_lossy(&o.stdout).trim().to_string();
        if !n.is_empty() {
            return n;
        }
    }
    if let Ok(n) = std::env::var("COMPUTERNAME") {
        return n;
    }
    std::fs::read_to_string("/etc/hostname")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Fuselane".into())
}

fn is_fuselane(info: &DeviceInfo) -> bool {
    info.device_model
        .as_deref()
        .is_some_and(|m| m.starts_with("Fuselane"))
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

impl Nearby {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        store: Arc<fuselane_core::Store>,
        state_dir: PathBuf,
        inbox: PathBuf,
        addrs: Addrs,
        emit: Emit,
        alias: String,
        discovery_port: u16,
    ) -> Arc<Nearby> {
        let trusted = store
            .setting("nearby_trusted")
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_str(&v).ok())
            .unwrap_or_default();
        let n = Arc::new(Nearby {
            state_dir,
            inbox,
            store,
            addrs,
            emit,
            identity: Mutex::new(None),
            server: tokio::sync::Mutex::new(None),
            discovery: tokio::sync::Mutex::new(None),
            discovery_on: Mutex::new(None),
            listener: Mutex::new(None),
            refreshing: tokio::sync::Mutex::new(()),
            starting: tokio::sync::Mutex::new(()),
            port: AtomicU64::new(0),
            everyone_until: Mutex::new(None),
            devices: Mutex::new(HashMap::new()),
            trusted: Mutex::new(trusted),
            pending: Mutex::new(None),
            next_request: AtomicU64::new(1),
            seq: AtomicU64::new(1),
            outgoing: Mutex::new(Vec::new()),
            incoming: Mutex::new(HashMap::new()),
            problem: Mutex::new(None),
            discovery_port,
            alias,
            phone: tokio::sync::Mutex::new(None),
            phone_view: Mutex::new(None),
            to_phones: Mutex::new(Vec::new()),
            phone_ip: Mutex::new(None),
            accepted_from: Mutex::new(None),
            received: Mutex::new(HashMap::new()),
            on_received: Mutex::new(None),
            on_text: Mutex::new(None),
            auto_copy: std::sync::atomic::AtomicBool::new(false),
            syncs: Mutex::new(Vec::new()),
            sync_status: Mutex::new(HashMap::new()),
            sync_busy: AtomicBool::new(false),
            sync_last: Mutex::new(None),
            packs: Mutex::new(None),
            progress_shown: Mutex::new(None),
        });
        n.load_syncs();
        n
    }

    fn fingerprint(&self) -> String {
        lock(&self.identity)
            .as_ref()
            .map(|i| i.fingerprint.clone())
            .unwrap_or_default()
    }

    fn info(&self) -> DeviceInfo {
        DeviceInfo {
            alias: self.alias.chars().take(64).collect(),
            version: fuselane_nearby::proto::VERSION.into(),
            device_model: Some(format!("Fuselane ({})", std::env::consts::OS)),
            device_type: Some("desktop".into()),
            fingerprint: self.fingerprint(),
            port: u16::try_from(self.port.load(Ordering::Relaxed))
                .unwrap_or(fuselane_nearby::proto::PORT),
            protocol: "https".into(),
            download: false,
        }
    }

    fn everyone(&self) -> Option<Duration> {
        let mut u = lock(&self.everyone_until);
        match *u {
            Some(t) if t > Instant::now() => Some(t - Instant::now()),
            Some(_) => {
                *u = None;
                None
            }
            None => None,
        }
    }

    /// Some computer is trusted: Nearby then starts with the app, so the two
    /// always find each other (REVIEW-2026-10-11 C7). Only trusted computers
    /// can see this one unless "Everyone" is turned on.
    pub fn has_trusted(&self) -> bool {
        !lock(&self.trusted).is_empty()
    }

    fn is_trusted(&self, fp: &str) -> bool {
        lock(&self.trusted)
            .iter()
            .any(|t| t.fingerprint.eq_ignore_ascii_case(fp))
    }

    pub fn running(&self) -> bool {
        self.port.load(Ordering::Relaxed) != 0
    }

    /// Starts the receiver and discovery (the first time the Send page opens).
    pub async fn start(self: &Arc<Self>) -> Result<NearbyView, UiError> {
        let _one = self.starting.lock().await;
        if self.running() {
            // Already on: ask who's around again (the Send page or the hand-off
            // dialog opened). Computers that trust this one answer at once, even
            // if they started after it and it hasn't announced itself since.
            if self.refresh_discovery().await {
                self.publish();
            }
            self.announce().await;
            return Ok(self.view());
        }
        let id = Identity::load_or_create(&self.state_dir).map_err(|e| {
            err(
                "nearby-identity",
                format!("Nearby couldn't set up this computer's identity ({e})."),
                None,
            )
        })?;
        *lock(&self.identity) = Some(id.clone());
        let server = Server::start(&id, Arc::new(Receiver(Arc::downgrade(self))), fuselane_nearby::proto::PORT)
            .await
            .map_err(|e| {
                err(
                    "nearby-port",
                    format!("Nearby couldn't start receiving ({e})."),
                    Some("Another app may be using the port. Quit LocalSend on this computer and try again."),
                )
            })?;
        self.port
            .store(u64::from(server.addr.port()), Ordering::Relaxed);
        *self.server.lock().await = Some(server);
        self.refresh_discovery().await;
        self.publish();
        Ok(self.view())
    }

    /// Makes sure discovery listens on this computer's networks as they are
    /// now. The first start can come before Wi-Fi is up (Nearby starts with
    /// the app when a computer is trusted), the address can change while the
    /// app runs (another network, a wake from sleep), and a listener can stop
    /// on an error: each of those used to leave Nearby deaf until a restart.
    /// Returns whether discovery is listening anew (false when nothing changed
    /// or the new setup failed; the next tick tries again).
    async fn refresh_discovery(self: &Arc<Self>) -> bool {
        let _one = self.refreshing.lock().await;
        let mut now = (self.addrs)();
        now.sort_unstable();
        now.dedup();
        let listening = lock(&self.listener)
            .as_ref()
            .is_some_and(|h| !h.is_finished());
        if listening && lock(&self.discovery_on).as_deref() == Some(now.as_slice()) {
            return false;
        }
        if !listening
            && now.is_empty()
            && lock(&self.discovery_on).as_deref() == Some(now.as_slice())
        {
            return false; // still no network: nothing new to try
        }
        if let Some(old) = lock(&self.listener).take() {
            old.abort();
        }
        *self.discovery.lock().await = None;
        *lock(&self.discovery_on) = Some(now.clone());
        let started = if now.is_empty() {
            Err(std::io::Error::other(
                "this computer isn't on Wi-Fi or Ethernet",
            ))
        } else {
            Discovery::start(&now, self.discovery_port)
        };
        let ok = started.is_ok();
        match started {
            Ok(d) => {
                let d = Arc::new(d);
                *self.discovery.lock().await = Some(d.clone());
                let me = Arc::downgrade(self);
                *lock(&self.listener) = Some(crate::rt::spawn(async move {
                    while let Ok((from, a)) = d.recv().await {
                        let Some(me) = me.upgrade() else { break };
                        me.heard(from, a);
                    }
                }));
                *lock(&self.problem) = None;
            }
            Err(e) => {
                *lock(&self.problem) = Some(format!(
                    "Devices can't be found right now: {e}. Join Wi-Fi or plug in Ethernet."
                ));
            }
        }
        ok
    }

    /// An announcement arrived: list the device, and answer it when it may see us.
    /// The answer goes out on its own task: a device that's slow to reply (or
    /// never does) mustn't stop this computer hearing everyone else.
    fn heard(self: &Arc<Self>, from: SocketAddr, a: fuselane_nearby::proto::Announcement) {
        if a.info.fingerprint.eq_ignore_ascii_case(&self.fingerprint()) {
            return; // ourselves
        }
        let addr = SocketAddr::new(from.ip(), a.info.port);
        let fp = a.info.fingerprint.clone();
        let trusted: Vec<String> = lock(&self.trusted)
            .iter()
            .map(|t| t.fingerprint.to_ascii_uppercase())
            .collect();
        let is_trusted = |f: &str| trusted.iter().any(|t| t.eq_ignore_ascii_case(f));
        {
            let mut devices = lock(&self.devices);
            if let Some(old) = devices.get(&fp)
                && old.addr.ip() != addr.ip()
                && old.at.elapsed() < KEEP_TRUSTED_ADDRESS
                && is_trusted(&fp)
            {
                return;
            }
            if !devices.contains_key(&fp) && devices.len() >= MAX_DEVICES {
                let stalest = devices
                    .iter()
                    .filter(|(k, _)| !is_trusted(k))
                    .min_by_key(|(_, s)| s.at)
                    .map(|(k, _)| k.clone());
                match stalest {
                    Some(k) => {
                        devices.remove(&k);
                    }
                    None => return, // only trusted devices: keep them
                }
            }
            devices.insert(
                fp.clone(),
                Seen {
                    info: a.info.clone(),
                    addr,
                    at: Instant::now(),
                },
            );
        }
        self.publish();
        if a.announce && (self.everyone().is_some() || self.is_trusted(&fp)) {
            let me = self.info();
            let t = Target {
                addr,
                fingerprint: (!fp.is_empty()).then_some(fp),
            };
            crate::rt::spawn(async move {
                let _ = fuselane_nearby::client::register(&me, &t).await;
            });
        }
    }

    /// Who can see this computer: everyone for 10 minutes, or trusted devices only.
    pub async fn set_everyone(self: &Arc<Self>, on: bool) -> NearbyView {
        *lock(&self.everyone_until) = on.then(|| Instant::now() + EVERYONE_FOR);
        if on {
            if self.running() {
                self.refresh_discovery().await;
            }
            self.announce().await;
        }
        self.publish();
        self.view()
    }

    async fn announce(&self) {
        if let Some(d) = self.discovery.lock().await.clone() {
            let _ = d
                .announce(&fuselane_nearby::proto::Announcement {
                    info: self.info(),
                    announce: true,
                })
                .await;
        }
    }

    /// Every few seconds: re-announce while visible to everyone, drop devices not
    /// heard from in a while, and refresh sending progress.
    pub async fn tick(self: &Arc<Self>) {
        if !self.running() {
            return;
        }
        // A network that came or changed since the last look: listen there,
        // and say hello when trusted computers (or everyone) may see this one.
        let fresh = self.refresh_discovery().await;
        if self.everyone().is_some() || (fresh && self.has_trusted()) {
            self.announce().await;
        }
        lock(&self.devices).retain(|_, d| d.at.elapsed() < FORGET_AFTER);
        for o in lock(&self.outgoing).iter_mut() {
            o.view.done = o.sent.load(Ordering::Relaxed).min(o.view.size);
        }
        self.publish();
        if !lock(&self.syncs).is_empty() {
            let me = self.clone();
            crate::rt::spawn(async move { me.sync_round(false).await });
        }
    }

    /// The next list position; only ever grows.
    fn next_seq(&self) -> u64 {
        self.seq.fetch_add(1, Ordering::Relaxed)
    }

    pub fn view(&self) -> NearbyView {
        let trusted = lock(&self.trusted).clone();
        let mut devices: Vec<DeviceView> = lock(&self.devices)
            .iter()
            .map(|(fp, s)| DeviceView {
                fingerprint: fp.clone(),
                alias: s.info.alias.clone(),
                kind: s
                    .info
                    .device_type
                    .clone()
                    .unwrap_or_else(|| "desktop".into()),
                model: s.info.device_model.clone(),
                trusted: trusted
                    .iter()
                    .any(|t| t.fingerprint.eq_ignore_ascii_case(fp)),
                fuselane: is_fuselane(&s.info),
            })
            .collect();
        devices.sort_by(|a, b| b.trusted.cmp(&a.trusted).then(a.alias.cmp(&b.alias)));
        let mut transfers: Vec<TransferView> = lock(&self.outgoing)
            .iter()
            .map(|o| o.view.clone())
            .collect();
        transfers.extend(lock(&self.incoming).values().cloned());
        transfers.extend(lock(&self.to_phones).iter().cloned());
        order(&mut transfers);
        // The phones now; while the page is busy for a moment, as last seen.
        let page = self.phone.try_lock().ok();
        let now = page.as_ref().and_then(|p| p.as_ref().map(phone_devices));
        let phone = lock(&self.phone_view).as_mut().map(|p| {
            if let Some(now) = now {
                p.phones = now;
            }
            p.clone()
        });
        drop(page);
        // Rows carry the name a phone has now, not the one it had then.
        for t in &mut transfers {
            if let (Some(id), Some(p)) = (&t.peer, &phone)
                && let Some(x) = p.phones.iter().find(|x| x.id == *id)
            {
                t.device.clone_from(&x.name);
            }
        }
        NearbyView {
            on: self.running(),
            me: self.alias.clone(),
            everyone_for: self.everyone().map(|d| d.as_secs()),
            devices,
            trusted,
            transfers,
            request: lock(&self.pending).as_ref().map(|p| p.view.clone()),
            problem: lock(&self.problem).clone(),
            phone,
            syncs: self.sync_views(),
        }
    }

    fn publish(&self) {
        (self.emit)(UiEvent::Nearby {
            view: Box::new(self.view()),
        });
    }

    fn save_trusted(&self) {
        if let Ok(json) = serde_json::to_string(&*lock(&self.trusted)) {
            let _ = self.store.set_setting("nearby_trusted", &json);
        }
    }

    fn trust(&self, fp: &str, alias: &str) {
        let mut t = lock(&self.trusted);
        if !t.iter().any(|x| x.fingerprint.eq_ignore_ascii_case(fp)) {
            t.push(Trusted {
                fingerprint: fp.to_ascii_uppercase(),
                alias: alias.to_string(),
                since: today(),
            });
        }
        drop(t);
        self.save_trusted();
    }

    pub fn forget(&self, fingerprint: &str) -> NearbyView {
        lock(&self.trusted).retain(|t| !t.fingerprint.eq_ignore_ascii_case(fingerprint));
        self.save_trusted();
        self.publish();
        self.view()
    }

    /// The person's answer to an incoming request.
    pub fn answer(&self, id: u64, accept: bool, trust: bool) -> Result<NearbyView, UiError> {
        let p = lock(&self.pending)
            .take_if(|p| p.view.id == id)
            .ok_or_else(|| err("nearby-gone", "That request has ended.", None))?;
        if accept
            && trust
            && let Some(fp) = &p.fingerprint
        {
            self.trust(fp, &p.view.alias);
        }
        let _ = p.answer.send((accept, trust));
        self.publish();
        Ok(self.view())
    }

    /// Sends `paths` to a device on the list.
    /// Hears about received text messages (to copy them, or say they arrived).
    pub fn set_on_text(&self, f: OnText) {
        *lock(&self.on_text) = Some(f);
    }

    /// Sends text (what was copied, usually) to a device: Fuselane copies it
    /// there; LocalSend shows it as a message.
    pub async fn send_text(
        self: &Arc<Self>,
        fingerprint: &str,
        text: &str,
    ) -> Result<NearbyView, UiError> {
        if text.trim().is_empty() {
            return Err(err(
                "nothing-to-send",
                "There's no text to send. Copy something first.",
                None,
            ));
        }
        if text.len() > fuselane_nearby::proto::MAX_TEXT {
            return Err(err(
                "too-big",
                "That's more than 64 KB of text.",
                Some("Save it as a file and send the file instead."),
            ));
        }
        let (info, addr) = lock(&self.devices)
            .get(fingerprint)
            .map(|s| (s.info.clone(), s.addr))
            .ok_or_else(|| {
                err(
                    "nearby-gone",
                    "That device isn't on the network anymore.",
                    Some("Ask them to open Fuselane or LocalSend, then try again."),
                )
            })?;
        let target = Target {
            addr,
            fingerprint: (!fingerprint.is_empty()).then(|| fingerprint.to_string()),
        };
        let id = format!("text-{}", self.next_request.fetch_add(1, Ordering::Relaxed));
        let first = text
            .lines()
            .next()
            .unwrap_or("")
            .chars()
            .take(80)
            .collect::<String>();
        let mut view = TransferView {
            id: id.clone(),
            direction: "out",
            device: info.alias.clone(),
            name: first,
            size: text.len() as u64,
            done: 0,
            state: "asking",
            text: Some(text.to_string()),
            seq: self.next_seq(),
            peer: Some(fingerprint.to_string()),
            at: now_ms(),
            ..TransferView::default()
        };
        lock(&self.outgoing).push(Out {
            view: view.clone(),
            sent: Arc::new(AtomicU64::new(0)),
            cancel: Arc::new(AtomicBool::new(false)),
        });
        self.publish();
        let me = self.info();
        let result = fuselane_nearby::client::send_text(&me, &target, text).await;
        match result {
            Ok(()) => {
                view.state = "done";
                view.done = view.size;
            }
            Err(fuselane_nearby::client::SendError::Declined) => view.state = "declined",
            Err(e) => {
                view.state = "failed";
                view.error = Some(e.to_string());
            }
        }
        if let Some(o) = lock(&self.outgoing).iter_mut().find(|o| o.view.id == id) {
            o.view = view;
        }
        self.publish();
        Ok(self.view())
    }

    /// Hears about the files of each finished incoming transfer.
    pub fn set_on_received(&self, f: Received) {
        *lock(&self.on_received) = Some(f);
    }

    /// This computer's name as others see it.
    pub fn alias(&self) -> String {
        self.alias.chars().take(64).collect()
    }

    pub fn set_packs(&self, p: Packs) {
        *lock(&self.packs) = Some(p);
    }

    pub async fn send(
        self: &Arc<Self>,
        fingerprint: &str,
        paths: Vec<String>,
    ) -> Result<NearbyView, UiError> {
        if !lock(&self.devices).contains_key(fingerprint) {
            return Err(err(
                "nearby-gone",
                "That device isn't on the network anymore.",
                Some("Ask them to open Fuselane or LocalSend, then try again."),
            ));
        }
        let mut files = vec![];
        for p in paths {
            let path = PathBuf::from(p.trim());
            let meta = std::fs::metadata(&path).map_err(|e| {
                err(
                    "send-missing",
                    format!("Fuselane couldn't open \"{}\" ({e}).", path.display()),
                    Some("Check the file is still there and pick it again."),
                )
            })?;
            if meta.is_dir() {
                // A folder goes as a folder: every file inside, named by its path.
                for e in folders::walk(&path) {
                    files.push(Outgoing {
                        path: e.path,
                        name: e.rel,
                        size: e.size,
                        mime: "application/octet-stream".into(),
                        ranges: vec![],
                    });
                }
                continue;
            }
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            files.push(Outgoing {
                path,
                name,
                size: meta.len(),
                mime: "application/octet-stream".into(),
                ranges: vec![],
            });
        }
        if files.is_empty() {
            return Err(err("send-missing", "Pick at least one file to send.", None));
        }
        let name = if files.len() == 1 {
            files[0].name.clone()
        } else {
            format!("{} files", files.len())
        };
        self.start_send(fingerprint, vec![files], name)
            .map(|_| self.view())
    }

    /// Hands a download over (C1, C2): its manifest first, so it shows up and
    /// starts on the other computer at once, then only its downloaded bytes.
    /// One row in the list, named after the download. Returns the row's id.
    pub fn send_handoff(
        self: &Arc<Self>,
        fingerprint: &str,
        manifest: Outgoing,
        pack: Outgoing,
        name: String,
    ) -> Result<String, UiError> {
        let sessions = if pack.size > 0 {
            vec![vec![manifest], vec![pack]]
        } else {
            vec![vec![manifest]]
        };
        self.start_send(fingerprint, sessions, name)
    }

    /// Sends each group of files as its own transfer, one after another, shown
    /// as one row; the first that fails ends it.
    fn start_send(
        self: &Arc<Self>,
        fingerprint: &str,
        sessions: Vec<Vec<Outgoing>>,
        name: String,
    ) -> Result<String, UiError> {
        let (info, addr) = lock(&self.devices)
            .get(fingerprint)
            .map(|s| (s.info.clone(), s.addr))
            .ok_or_else(|| {
                err(
                    "nearby-gone",
                    "That device isn't on the network anymore.",
                    Some("Ask them to open Fuselane or LocalSend, then try again."),
                )
            })?;
        let files: Vec<Outgoing> = sessions.iter().flatten().cloned().collect();
        // One whole file can be looked at from its row.
        let path = match files.as_slice() {
            [f] if f.ranges.is_empty() => Some(f.path.display().to_string()),
            _ => None,
        };
        let id = format!("out-{}", self.next_request.fetch_add(1, Ordering::Relaxed));
        let id_out = id.clone();
        let (sent, cancel) = (
            Arc::new(AtomicU64::new(0)),
            Arc::new(AtomicBool::new(false)),
        );
        lock(&self.outgoing).push(Out {
            view: TransferView {
                id: id.clone(),
                direction: "out",
                device: info.alias.clone(),
                name,
                size: files.iter().map(|f| f.size).sum(),
                done: 0,
                state: "asking",
                error: None,
                path,
                text: None,
                seq: self.next_seq(),
                peer: (!fingerprint.is_empty()).then(|| fingerprint.to_string()),
                at: now_ms(),
                ..TransferView::default()
            },
            sent: sent.clone(),
            cancel: cancel.clone(),
        });
        self.publish();
        let me = self.clone();
        let target = Target {
            addr,
            fingerprint: (!fingerprint.is_empty()).then(|| fingerprint.to_string()),
        };
        crate::rt::spawn(async move {
            let my = me.info();
            // Once bytes flow, it's "sending"; its progress is refreshed a few
            // times a second while it goes (not just at the 3-second tick).
            let watch = {
                let (me, id, sent) = (me.clone(), id.clone(), sent.clone());
                crate::rt::spawn(async move {
                    let mut last = 0;
                    loop {
                        tokio::time::sleep(Duration::from_millis(300)).await;
                        let now = sent.load(Ordering::Relaxed);
                        if now == last {
                            continue;
                        }
                        last = now;
                        if let Some(o) = lock(&me.outgoing).iter_mut().find(|o| o.view.id == id) {
                            if o.view.state == "asking" {
                                o.view.state = "sending";
                            }
                            o.view.done = now.min(o.view.size);
                        }
                        me.publish();
                    }
                })
            };
            let mut r = Ok(0);
            for group in &sessions {
                r = fuselane_nearby::client::send(
                    &my,
                    &target,
                    group,
                    sent.clone(),
                    cancel.clone(),
                )
                .await;
                if r.is_err() {
                    break;
                }
            }
            watch.abort();
            if let Some(o) = lock(&me.outgoing).iter_mut().find(|o| o.view.id == id) {
                o.view.done = sent.load(Ordering::Relaxed).min(o.view.size);
                match r {
                    Ok(_) => {
                        o.view.state = "done";
                        o.view.done = o.view.size;
                    }
                    Err(SendError::Declined) => o.view.state = "declined",
                    Err(SendError::Cancelled) => o.view.state = "cancelled",
                    Err(SendError::CancelledByThem) => {
                        o.view.state = "cancelled";
                        o.view.error = Some("They cancelled it.".into());
                    }
                    Err(e) => {
                        o.view.state = "failed";
                        o.view.error = Some(format!("Couldn't send: {e}."));
                    }
                }
            }
            me.publish();
        });
        Ok(id_out)
    }

    /// Stops a transfer from either side: an outgoing one stops sending; an
    /// incoming one stops receiving and its partial file is removed.
    pub async fn cancel(&self, id: &str) {
        if self.take_back(id).await {
            return;
        }
        if let Some(o) = lock(&self.outgoing).iter().find(|o| o.view.id == id) {
            o.cancel.store(true, Ordering::Relaxed);
            return;
        }
        // An id may name one transfer or a whole selection from a phone.
        let live: Vec<(String, bool)> = lock(&self.incoming)
            .iter()
            .filter(|(k, v)| {
                v.state == "receiving" && (k.as_str() == id || v.batch.as_deref() == Some(id))
            })
            .map(|(k, v)| (k.clone(), v.batch.is_some()))
            .collect();
        // Files of a phone selection that haven't started yet have no row to
        // cancel: stop the selection itself so the phone's next uploads are
        // refused (a batch id only matches rows that came from a phone).
        let is_phone_batch = lock(&self.incoming)
            .values()
            .any(|v| v.batch.as_deref() == Some(id));
        if is_phone_batch && let Some(page) = self.phone.lock().await.as_ref() {
            page.cancel(id);
        }
        for (key, from_phone) in live {
            if from_phone {
                if let Some(page) = self.phone.lock().await.as_ref() {
                    page.cancel(&key);
                }
            } else if let Some(server) = self.server.lock().await.as_ref() {
                server.cancel(&key);
            }
        }
    }

    /// Takes back files still waiting on phones, by a row's id or the id of
    /// everything sent to every phone at once. False when there are none.
    async fn take_back(&self, id: &str) -> bool {
        let taken: Vec<String> = {
            let mut rows = lock(&self.to_phones);
            let mut taken = vec![];
            for v in rows.iter_mut() {
                if v.state == "asking" && (v.id == id || v.group.as_deref() == Some(id)) {
                    v.state = "cancelled";
                    taken.push(v.id.clone());
                }
            }
            taken
        };
        if taken.is_empty() {
            return false;
        }
        if let Some(page) = self.phone.lock().await.as_ref() {
            for id in &taken {
                page.unoffer(id);
            }
        }
        self.publish();
        true
    }

    /// Clears finished transfers from the list.
    pub async fn clear(&self, id: &str) -> NearbyView {
        let gone: Vec<String> = {
            let mut rows = lock(&self.to_phones);
            let out = rows
                .iter()
                .filter(|v| v.state != "asking" && (v.id == id || v.group.as_deref() == Some(id)))
                .map(|v| v.id.clone())
                .collect::<Vec<_>>();
            rows.retain(|v| !out.contains(&v.id));
            out
        };
        // A saved file can't be saved again once its row is gone.
        if !gone.is_empty()
            && let Some(page) = self.phone.lock().await.as_ref()
        {
            for id in &gone {
                page.unoffer(id);
            }
        }
        lock(&self.outgoing)
            .retain(|o| o.view.id != id || matches!(o.view.state, "asking" | "sending"));
        lock(&self.incoming)
            .retain(|k, v| (k != id && v.batch.as_deref() != Some(id)) || v.state == "receiving");
        self.publish();
        self.view()
    }

    /// Turns the phone page on (a fresh link each time) or off.
    pub async fn set_phone(self: &Arc<Self>, on: bool) -> Result<NearbyView, UiError> {
        let mut page = self.phone.lock().await;
        if !on {
            *page = None;
            *lock(&self.phone_view) = None;
            for v in lock(&self.to_phones).iter_mut() {
                if v.state == "asking" {
                    v.state = "cancelled";
                }
            }
            // Held until here, so turning it on again can't meet a half-done stop.
            drop(page);
            self.publish();
            return Ok(self.view());
        }
        // Already on: the same link, so phones that are here stay.
        if page.is_some() {
            drop(page);
            return Ok(self.view());
        }
        let ip = (self.addrs)().into_iter().next().ok_or_else(|| {
            err(
                "nearby-no-network",
                "This computer isn't on a network a phone can reach.",
                Some("Join the same Wi-Fi as the phone, then try again."),
            )
        })?;
        let started = fuselane_nearby::web::PhonePage::start(
            Arc::new(PhoneHost(Arc::downgrade(self))),
            self.inbox.clone(),
            self.alias.clone(),
        )
        .await
        .map_err(|e| {
            err(
                "nearby-phone",
                format!("Couldn't start the phone page ({e})."),
                None,
            )
        })?;
        *lock(&self.phone_ip) = Some(ip);
        *lock(&self.phone_view) = Some(phone_link(&started, ip));
        *page = Some(started);
        drop(page);
        self.publish();
        Ok(self.view())
    }

    /// The phones a send goes to: `to`, or every phone that's here.
    fn phone_targets(
        page: &fuselane_nearby::web::PhonePage,
        to: Option<&str>,
    ) -> Result<Vec<fuselane_nearby::web::Phone>, UiError> {
        let targets: Vec<_> = page
            .phones()
            .into_iter()
            .filter(|p| p.left.is_none() && to.is_none_or(|id| p.id == id))
            .collect();
        if targets.is_empty() {
            return Err(err(
                "phone-gone",
                match to {
                    Some(_) => "That phone isn't connected anymore.",
                    None => "No phone is connected.",
                },
                Some("Open the page on the phone again, or scan the code."),
            ));
        }
        Ok(targets)
    }

    /// Puts files up for a phone (or, with `None`, for every phone here) to save.
    pub async fn phone_send(
        &self,
        to: Option<String>,
        paths: Vec<String>,
    ) -> Result<NearbyView, UiError> {
        let mut files = vec![];
        for p in paths {
            // As picked: a name may end in a space.
            let path = PathBuf::from(p);
            let meta = std::fs::metadata(&path).map_err(|e| {
                err(
                    "send-missing",
                    format!("Fuselane couldn't open \"{}\" ({e}).", path.display()),
                    None,
                )
            })?;
            if meta.is_dir() {
                return Err(err(
                    "send-folder",
                    "Only files can be offered for now.",
                    Some("Zip the folder and offer the zip."),
                ));
            }
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            files.push((path, name, meta.len()));
        }
        if files.is_empty() {
            return Err(err("send-missing", "Pick at least one file to send.", None));
        }
        {
            let page = self.phone.lock().await;
            let page = page.as_ref().ok_or_else(phone_off)?;
            let targets = Self::phone_targets(page, to.as_deref())?;
            for (path, name, size) in files {
                let group = to.is_none().then(|| format!("all-{}", self.next_id()));
                for phone in &targets {
                    let id = format!("offer-{}", self.next_id());
                    let offered = page.offer(
                        &phone.id,
                        fuselane_nearby::web::Offer {
                            id: id.clone(),
                            path: path.clone(),
                            name: name.clone(),
                            size,
                        },
                    );
                    if offered {
                        lock(&self.to_phones).push(TransferView {
                            id,
                            direction: "out",
                            device: phone.name.clone(),
                            name: name.clone(),
                            size,
                            path: Some(path.display().to_string()),
                            state: "asking",
                            seq: self.next_seq(),
                            peer: Some(phone.id.clone()),
                            group: group.clone(),
                            at: now_ms(),
                            ..TransferView::default()
                        });
                    }
                }
            }
        }
        self.publish();
        Ok(self.view())
    }

    /// Sends text to a phone's chat (or, with `None`, to every phone here).
    pub async fn phone_text(&self, to: Option<String>, text: &str) -> Result<NearbyView, UiError> {
        if text.trim().is_empty() {
            return Err(err(
                "send-text-empty",
                "There's no text to send.",
                Some("Type some, or copy some first."),
            ));
        }
        if text.len() > fuselane_nearby::proto::MAX_TEXT {
            return Err(err(
                "send-text-long",
                "That's more text than can go this way (64 KB).",
                Some("Save it to a file and send the file instead."),
            ));
        }
        {
            let page = self.phone.lock().await;
            let page = page.as_ref().ok_or_else(phone_off)?;
            let group = to.is_none().then(|| format!("all-{}", self.next_id()));
            for phone in Self::phone_targets(page, to.as_deref())? {
                if page.say(&phone.id, text) {
                    lock(&self.to_phones).push(TransferView {
                        id: format!("say-{}", self.next_id()),
                        direction: "out",
                        device: phone.name,
                        state: "done",
                        seq: self.next_seq(),
                        peer: Some(phone.id),
                        group: group.clone(),
                        ..text_row(text)
                    });
                }
            }
        }
        self.keep_texts_few();
        self.publish();
        Ok(self.view())
    }

    /// Names a phone on this computer.
    pub async fn phone_rename(&self, id: &str, name: &str) -> Result<NearbyView, UiError> {
        {
            let page = self.phone.lock().await;
            let page = page.as_ref().ok_or_else(phone_off)?;
            if !page.phones().iter().any(|p| p.id == id) {
                return Err(phone_gone());
            }
            page.rename(id, name).ok_or_else(|| {
                err(
                    "phone-name",
                    "That name can't be used.",
                    Some("Type a name with letters or numbers."),
                )
            })?;
        }
        self.publish();
        Ok(self.view())
    }

    /// The answer to "same phone?": its chat, files and rows go on together, or
    /// it isn't asked again.
    pub async fn phone_same(&self, id: &str, old: &str, same: bool) -> Result<NearbyView, UiError> {
        {
            let page = self.phone.lock().await;
            let page = page.as_ref().ok_or_else(phone_off)?;
            let done = if same {
                page.merge(id, old)
            } else {
                page.different(id, old)
            };
            if !done {
                return Err(phone_gone());
            }
        }
        if same {
            let mut inc = lock(&self.incoming);
            for v in inc.values_mut() {
                if v.peer.as_deref() == Some(old) {
                    v.peer = Some(id.to_string());
                }
            }
            drop(inc);
            for v in lock(&self.to_phones).iter_mut() {
                if v.peer.as_deref() == Some(old) {
                    v.peer = Some(id.to_string());
                }
            }
        }
        self.publish();
        Ok(self.view())
    }

    /// Takes a phone off the page. The link and its code change, so it can't come
    /// back by the one it has; the other phones stay.
    pub async fn phone_remove(&self, id: &str) -> Result<NearbyView, UiError> {
        {
            let page = self.phone.lock().await;
            let page = page.as_ref().ok_or_else(phone_off)?;
            if !page.remove(id) {
                return Err(phone_gone());
            }
            if let Some(ip) = *lock(&self.phone_ip) {
                *lock(&self.phone_view) = Some(phone_link(page, ip));
            }
        }
        for v in lock(&self.to_phones).iter_mut() {
            if v.peer.as_deref() == Some(id) && v.state == "asking" {
                v.state = "cancelled";
            }
        }
        self.publish();
        Ok(self.view())
    }

    fn next_id(&self) -> u64 {
        self.next_request.fetch_add(1, Ordering::Relaxed)
    }

    /// A phone's name now. Waits for nothing: the page may be busy for a moment,
    /// and then it's the name as last seen.
    fn phone_name(&self, id: &str) -> String {
        let now = self
            .phone
            .try_lock()
            .ok()
            .and_then(|p| p.as_ref().map(phone_devices))
            .or_else(|| lock(&self.phone_view).as_ref().map(|v| v.phones.clone()));
        now.into_iter()
            .flatten()
            .find(|x| x.id == id)
            .map(|x| x.name)
            .unwrap_or_else(|| "A phone (browser)".into())
    }

    /// Phone chats keep their newest texts; the whole list goes to the window on
    /// every change, so it must stay small.
    fn keep_texts_few(&self) {
        let mut seqs: Vec<(u64, usize)> = lock(&self.incoming)
            .values()
            .chain(lock(&self.to_phones).iter())
            .filter(|v| is_phone_text(v))
            .map(|v| (v.seq, v.size as usize))
            .collect();
        seqs.sort_unstable_by(|a, b| b.cmp(a));
        let mut bytes = 0;
        let from = seqs
            .iter()
            .enumerate()
            .find(|(i, (_, n))| {
                bytes += n;
                *i >= PHONE_TEXTS || (bytes > PHONE_TEXT_BYTES && *i > 0)
            })
            .map(|(_, (seq, _))| *seq);
        if let Some(from) = from {
            lock(&self.incoming).retain(|_, v| !is_phone_text(v) || v.seq > from);
            lock(&self.to_phones).retain(|v| !is_phone_text(v) || v.seq > from);
        }
    }

    /// The file behind a row: received here, or sent from here.
    pub fn file_path(&self, id: &str) -> Option<PathBuf> {
        let path = lock(&self.incoming)
            .get(id)
            .map(|v| v.path.clone())
            .or_else(|| {
                lock(&self.to_phones)
                    .iter()
                    .find(|v| v.id == id || v.group.as_deref() == Some(id))
                    .map(|v| v.path.clone())
            })
            .or_else(|| {
                lock(&self.outgoing)
                    .iter()
                    .find(|o| o.view.id == id)
                    .map(|o| o.view.path.clone())
            });
        path.flatten().map(PathBuf::from)
    }
}

/// The receiving server's view of the app (held weakly so the app can go away).
struct Receiver(std::sync::Weak<Nearby>);

impl Host for Receiver {
    fn sink(
        &self,
        _session: &str,
        file: &fuselane_nearby::proto::FileMeta,
    ) -> Option<Box<dyn fuselane_nearby::Sink>> {
        let n = self.0.upgrade()?;
        let packs = lock(&n.packs).clone()?;
        (packs.sink)(&file.file_name)
    }

    fn me(&self) -> DeviceInfo {
        self.0
            .upgrade()
            .map(|n| n.info())
            .unwrap_or_else(|| DeviceInfo {
                alias: "Fuselane".into(),
                version: fuselane_nearby::proto::VERSION.into(),
                device_model: None,
                device_type: None,
                fingerprint: String::new(),
                port: fuselane_nearby::proto::PORT,
                protocol: "https".into(),
                download: false,
            })
    }

    fn seen(&self, from: SocketAddr, info: DeviceInfo, verified: Option<String>) {
        let Some(n) = self.0.upgrade() else { return };
        // Only a verified fingerprint names a device that registers itself.
        let Some(fp) = verified else { return };
        if fp.eq_ignore_ascii_case(&n.fingerprint()) {
            return;
        }
        let addr = SocketAddr::new(from.ip(), info.port);
        lock(&n.devices).insert(
            fp,
            Seen {
                info,
                addr,
                at: Instant::now(),
            },
        );
        n.publish();
    }

    fn decide<'a>(
        &'a self,
        _from: SocketAddr,
        verified: Option<String>,
        req: &'a PrepareUpload,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Decision> + Send + 'a>> {
        Box::pin(async move {
            let Some(n) = self.0.upgrade() else {
                return Decision::Decline;
            };
            // A hand-off's bytes, expected here by their random id: taken
            // without asking (the manifest before them was accepted already).
            let packs = lock(&n.packs).clone();
            if let Some(p) = packs
                && !req.files.is_empty()
                && req.files.values().all(|f| (p.expected)(&f.file_name))
            {
                *lock(&n.accepted_from) = verified;
                return Decision::Accept {
                    dir: n.inbox.clone(),
                    only: None,
                };
            }
            let trusted = verified.as_deref().is_some_and(|fp| n.is_trusted(fp));
            if trusted {
                // Text from a verified, trusted computer goes straight to the clipboard.
                n.auto_copy.store(true, Ordering::Relaxed);
                *lock(&n.accepted_from) = verified;
                return Decision::Accept {
                    dir: n.inbox.clone(),
                    only: None,
                };
            }
            // Trusted only: nobody else may send.
            if n.everyone().is_none() {
                return Decision::Decline;
            }
            if lock(&n.pending).is_some() {
                return Decision::Busy;
            }
            let (tx, rx) = tokio::sync::oneshot::channel();
            let id = n.next_request.fetch_add(1, Ordering::Relaxed);
            *lock(&n.pending) = Some(Pending {
                view: RequestView {
                    id,
                    alias: req.info.alias.clone(),
                    kind: req
                        .info
                        .device_type
                        .clone()
                        .unwrap_or_else(|| "desktop".into()),
                    model: req.info.device_model.clone(),
                    files: req
                        .files
                        .values()
                        .map(|f| f.file_name.clone())
                        .take(50)
                        .collect(),
                    total: req.files.values().map(|f| f.size).sum(),
                    verified: verified.is_some(),
                    text: (req.files.len() == 1)
                        .then(|| req.files.values().next().and_then(|f| f.message()))
                        .flatten()
                        .map(str::to_string),
                },
                answer: tx,
                fingerprint: verified.clone(),
            });
            n.publish();
            let answer = tokio::time::timeout(Duration::from_secs(110), rx).await;
            // Unanswered: the request goes away by itself.
            if lock(&n.pending).as_ref().is_some_and(|p| p.view.id == id) {
                lock(&n.pending).take();
                n.publish();
            }
            match answer {
                Ok(Ok((true, _))) => {
                    *lock(&n.accepted_from) = verified;
                    Decision::Accept {
                        dir: n.inbox.clone(),
                        only: None,
                    }
                }
                _ => Decision::Decline,
            }
        })
    }

    fn started(&self, session: &str, from: &DeviceInfo, names: &[String], total: u64) {
        let Some(n) = self.0.upgrade() else { return };
        lock(&n.incoming).insert(
            session.to_string(),
            TransferView {
                id: session.to_string(),
                direction: "in",
                device: from.alias.clone(),
                name: if names.len() == 1 {
                    names[0].clone()
                } else {
                    format!("{} files", names.len())
                },
                size: total,
                done: 0,
                state: "receiving",
                error: None,
                path: None,
                text: None,
                seq: n.next_seq(),
                peer: lock(&n.accepted_from).take(),
                at: now_ms(),
                ..TransferView::default()
            },
        );
        n.publish();
    }

    fn progress(&self, session: &str, _file: &str, written: u64) {
        let Some(n) = self.0.upgrade() else { return };
        if let Some(v) = lock(&n.incoming).get_mut(session) {
            v.done = written.max(v.done);
        }
        // Shown a few times a second while it arrives, not at the 3-second tick.
        let due = {
            let mut last = lock(&n.progress_shown);
            let due = last.is_none_or(|t| t.elapsed() >= Duration::from_millis(300));
            if due {
                *last = Some(Instant::now());
            }
            due
        };
        if due {
            n.publish();
        }
    }

    fn file_done(&self, session: &str, _file: &str, path: &Path) {
        let Some(n) = self.0.upgrade() else { return };
        let mut inc = lock(&n.incoming);
        let v = inc
            .entry(session.to_string())
            .or_insert_with(|| TransferView {
                id: session.to_string(),
                direction: "in",
                state: "receiving",
                seq: n.next_seq(),
                ..TransferView::default()
            });
        // One file: its saved name (it may have been numbered). Several: the folder.
        if !v.name.ends_with(" files") {
            v.name = path
                .file_name()
                .map(|x| x.to_string_lossy().into_owned())
                .unwrap_or_default();
        }
        v.path = Some(path.display().to_string());
        drop(inc);
        lock(&n.received)
            .entry(session.to_string())
            .or_default()
            .push(path.to_path_buf());
        n.publish();
    }

    fn message(&self, from: &DeviceInfo, text: &str) {
        let Some(n) = self.0.upgrade() else { return };
        let trusted = n.auto_copy.swap(false, Ordering::Relaxed);
        let id = format!("text-in-{}", n.next_request.fetch_add(1, Ordering::Relaxed));
        lock(&n.incoming).insert(
            id.clone(),
            TransferView {
                id,
                direction: "in",
                device: from.alias.clone(),
                state: "done",
                seq: n.next_seq(),
                peer: lock(&n.accepted_from).take(),
                ..text_row(text)
            },
        );
        if let Some(f) = lock(&n.on_text).clone() {
            f(&from.alias, text, trusted);
        }
        n.publish();
    }

    fn ended(&self, session: &str, how: Ended) {
        let Some(n) = self.0.upgrade() else { return };
        let files = lock(&n.received).remove(session).unwrap_or_default();
        if matches!(how, Ended::Done)
            && let Some(f) = lock(&n.on_received).clone()
        {
            f(files);
        }
        if let Some(v) = lock(&n.incoming).get_mut(session) {
            match how {
                Ended::Done => {
                    v.state = "done";
                    v.done = v.size;
                }
                Ended::Cancelled => v.state = "cancelled",
                Ended::Failed(why) => {
                    v.state = "failed";
                    v.error = Some(format!("It didn't arrive: {why}."));
                }
            }
        }
        n.publish();
    }
}

/// IPv4 addresses on networks where other devices can be (not phone tethers).
pub fn lan_addrs() -> Vec<Ipv4Addr> {
    fuselane_netif::list()
        .unwrap_or_default()
        .into_iter()
        .filter(|i| {
            i.usable()
                && matches!(
                    i.kind,
                    fuselane_netif::Kind::Wifi
                        | fuselane_netif::Kind::Ethernet
                        | fuselane_netif::Kind::Other
                )
        })
        .flat_map(|i| i.addrs)
        .filter_map(|a| match a {
            IpAddr::V4(v4) if !v4.is_loopback() => Some(v4),
            _ => None,
        })
        .collect()
}

/// Texts kept from and to phones, and their bytes.
const PHONE_TEXTS: usize = 300;
const PHONE_TEXT_BYTES: usize = 1 << 20;

fn is_phone_text(v: &TransferView) -> bool {
    v.text.is_some() && v.peer.as_deref().is_some_and(|p| p.starts_with("ph-"))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

/// What a text's row says, whoever it's from.
fn text_row(text: &str) -> TransferView {
    TransferView {
        name: text.lines().next().unwrap_or("").chars().take(80).collect(),
        size: text.len() as u64,
        done: text.len() as u64,
        text: Some(text.to_string()),
        at: now_ms(),
        ..TransferView::default()
    }
}

fn phone_off() -> UiError {
    err(
        "nearby-phone",
        "The phone page is off.",
        Some("Turn it on and scan the code with the phone first."),
    )
}

fn phone_gone() -> UiError {
    err(
        "phone-gone",
        "That phone isn't connected anymore.",
        Some("Open the page on the phone again, or scan the code."),
    )
}

fn phone_devices(page: &fuselane_nearby::web::PhonePage) -> Vec<PhoneDevice> {
    page.phones()
        .into_iter()
        .map(|p| PhoneDevice {
            id: p.id,
            name: p.name,
            kind: p.kind,
            model: p.model,
            left: p.left.map(|d| d.as_secs()),
            maybe: p.maybe,
        })
        .collect()
}

/// The link to scan and its code.
fn phone_link(page: &fuselane_nearby::web::PhonePage, ip: Ipv4Addr) -> PhoneView {
    let url = page.url(ip);
    let qr = qrcode::QrCode::new(url.as_bytes())
        .map(|c| {
            c.render::<qrcode::render::svg::Color<'_>>()
                .quiet_zone(false)
                .min_dimensions(160, 160)
                .dark_color(qrcode::render::svg::Color("#1b1f27"))
                .light_color(qrcode::render::svg::Color("#ffffff"))
                .build()
        })
        .unwrap_or_default();
    PhoneView {
        url,
        qr,
        phones: phone_devices(page),
    }
}

/// The phone page's view of the app.
struct PhoneHost(std::sync::Weak<Nearby>);

impl fuselane_nearby::web::PageHost for PhoneHost {
    fn phones(&self) {
        let Some(n) = self.0.upgrade() else { return };
        n.publish();
    }

    fn saved(&self, offer: &str) {
        let Some(n) = self.0.upgrade() else { return };
        if let Some(v) = lock(&n.to_phones).iter_mut().find(|v| v.id == offer) {
            v.state = "done";
            v.done = v.size;
        }
        n.publish();
    }

    fn receiving(&self, phone: &str, id: &str, name: &str, size: u64) {
        let Some(n) = self.0.upgrade() else { return };
        let device = n.phone_name(phone);
        lock(&n.incoming).insert(
            id.to_string(),
            TransferView {
                id: id.to_string(),
                direction: "in",
                device,
                name: name.to_string(),
                size,
                done: 0,
                state: "receiving",
                error: None,
                path: None,
                text: None,
                seq: n.next_seq(),
                peer: Some(phone.to_string()),
                at: now_ms(),
                ..TransferView::default()
            },
        );
        n.publish();
    }

    fn batch(&self, id: &str, batch: &str, index: u32, files: u32, bytes: u64) {
        let Some(n) = self.0.upgrade() else { return };
        if let Some(v) = lock(&n.incoming).get_mut(id) {
            v.batch = Some(batch.to_string());
            v.batch_index = index;
            v.batch_files = files;
            v.batch_bytes = bytes;
        }
        n.publish();
    }

    fn progress(&self, id: &str, written: u64) {
        let Some(n) = self.0.upgrade() else { return };
        if let Some(v) = lock(&n.incoming).get_mut(id) {
            v.done = written;
        }
    }

    fn received(&self, id: &str, result: Result<PathBuf, String>) {
        let Some(n) = self.0.upgrade() else { return };
        if let Some(v) = lock(&n.incoming).get_mut(id) {
            match result {
                Ok(p) => {
                    v.state = "done";
                    v.done = v.size;
                    v.name = p
                        .file_name()
                        .map(|x| x.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    v.path = Some(p.display().to_string());
                }
                Err(why) if why == "cancelled" => v.state = "cancelled",
                Err(why) => {
                    v.state = "failed";
                    v.error = Some(format!("It didn't arrive: {why}."));
                }
            }
        }
        n.publish();
    }

    fn text(&self, phone: &str, text: &str) {
        let Some(n) = self.0.upgrade() else { return };
        let id = format!("text-in-{}", n.next_id());
        let device = n.phone_name(phone);
        lock(&n.incoming).insert(
            id.clone(),
            TransferView {
                id,
                direction: "in",
                device: device.clone(),
                state: "done",
                seq: n.next_seq(),
                peer: Some(phone.to_string()),
                ..text_row(text)
            },
        );
        n.keep_texts_few();
        // A chat with several phones mustn't keep replacing what was copied
        // here: it's copied from the chat, with its Copy button.
        if let Some(f) = lock(&n.on_text).clone() {
            f(&device, text, false);
        }
        n.publish();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Side {
        n: Arc<Nearby>,
        inbox: tempfile::TempDir,
        _state: tempfile::TempDir,
    }

    async fn side(name: &str) -> Side {
        side_on(
            name,
            Arc::new(Vec::new),
            54_000 + (std::process::id() % 900) as u16,
        )
        .await
    }

    /// A side whose networks the test decides (and its own discovery port, so
    /// other tests' sides don't hear it).
    async fn side_on(name: &str, addrs: Addrs, discovery_port: u16) -> Side {
        let state = tempfile::tempdir().unwrap();
        let inbox = tempfile::tempdir().unwrap();
        let store = Arc::new(fuselane_core::Store::open(&state.path().join("db")).unwrap());
        let n = Nearby::new(
            store,
            state.path().to_path_buf(),
            inbox.path().to_path_buf(),
            addrs,
            Arc::new(|_| {}),
            name.into(),
            discovery_port,
        );
        n.start().await.unwrap();
        Side {
            n,
            inbox,
            _state: state,
        }
    }

    fn addr(s: &Side) -> SocketAddr {
        SocketAddr::from(([127, 0, 0, 1], s.n.info().port))
    }

    /// `a` introduces itself to `b` (what answering an announcement does).
    async fn introduce(a: &Side, b: &Side) {
        let t = Target {
            addr: addr(b),
            fingerprint: Some(b.n.fingerprint()),
        };
        fuselane_nearby::client::register(&a.n.info(), &t)
            .await
            .unwrap();
    }

    async fn until(what: &str, f: impl Fn() -> bool) {
        for _ in 0..200 {
            if f() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("timed out waiting for {what}");
    }

    fn row(id: &str, seq: u64, batch: Option<&str>, index: u32) -> TransferView {
        TransferView {
            id: id.into(),
            seq,
            batch: batch.map(String::from),
            batch_index: index,
            ..TransferView::default()
        }
    }

    #[test]
    fn the_newest_selection_is_on_top_and_each_keeps_its_own_order() {
        // Rows arrive from a hash map: any order. Two phone selections, a
        // lone file between them, and a later one.
        let mut v = vec![
            row("b2", 9, Some("B"), 2),
            row("a1", 2, Some("A"), 1),
            row("solo", 5, None, 0),
            row("b0", 7, Some("B"), 0),
            row("a0", 1, Some("A"), 0),
            row("c0", 12, None, 0),
            row("b1", 8, Some("B"), 1),
            row("a2", 3, Some("A"), 2),
        ];
        order(&mut v);
        let ids: Vec<String> = v.iter().map(|t| t.id.clone()).collect();
        assert_eq!(ids, ["c0", "b0", "b1", "b2", "solo", "a0", "a1", "a2"]);
        // Stable: ordering again, or from another starting order, is the same.
        v.reverse();
        order(&mut v);
        assert_eq!(v.iter().map(|t| t.id.clone()).collect::<Vec<_>>(), ids);
    }

    #[test]
    fn a_batch_keeps_its_place_when_progress_changes_a_row() {
        let mut v = vec![row("x0", 1, Some("X"), 0), row("y0", 2, Some("Y"), 0)];
        order(&mut v);
        v[1].done = 99;
        v[1].state = "done";
        order(&mut v);
        assert_eq!(v[0].id, "y0");
        assert_eq!(v[1].id, "x0");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn files_a_phone_sends_together_share_a_batch_and_cancel_as_one() {
        use fuselane_nearby::web::PageHost;
        let n = side("Desk").await.n;
        let host = PhoneHost(Arc::downgrade(&n));
        for i in 0..3u32 {
            let id = format!("f{i}");
            host.receiving("ph-1", &id, &format!("{i}.jpg"), 10);
            host.batch(&id, "sel1", i, 3, 30);
        }
        host.receiving("ph-1", "later", "z.jpg", 5);
        let v = n.view().transfers;
        let ids: Vec<&str> = v.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["later", "f0", "f1", "f2"]);
        assert!(v[1..].iter().all(|t| t.batch.as_deref() == Some("sel1")
            && t.batch_files == 3
            && t.batch_bytes == 30));
        // Finished rows go away together by the batch id; the live one stays.
        host.received("f0", Ok(PathBuf::from("/x/0.jpg")));
        host.received("f1", Err("cancelled".into()));
        host.received("f2", Err("the connection dropped".into()));
        let v = n.view().transfers;
        assert_eq!(v[2].state, "cancelled");
        assert_eq!(v[3].state, "failed");
        n.clear("sel1").await;
        let v = n.view().transfers;
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].id, "later");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_files_of_a_finished_incoming_transfer_are_handed_on() {
        let a = side("Maya's MacBook Air").await;
        let b = side("STUDIO-PC").await;
        introduce(&a, &b).await;
        let fa = a.n.fingerprint();
        until("b to list a", || {
            b.n.view().devices.iter().any(|d| d.fingerprint == fa)
        })
        .await;
        let got: Arc<Mutex<Vec<PathBuf>>> = Arc::default();
        a.n.set_on_received({
            let got = got.clone();
            Arc::new(move |files| lock(&got).extend(files))
        });
        a.n.set_everyone(true).await;
        let out = tempfile::tempdir().unwrap();
        let part = out.path().join("os.iso.fuselane");
        let manifest = out.path().join("os.iso.fuselane-handoff");
        std::fs::write(&part, vec![1u8; 50_000]).unwrap();
        std::fs::write(&manifest, b"{}").unwrap();
        b.n.send(
            &fa,
            vec![part.display().to_string(), manifest.display().to_string()],
        )
        .await
        .unwrap();
        until("the request", || a.n.view().request.is_some()).await;
        let req = a.n.view().request.unwrap();
        a.n.answer(req.id, true, false).unwrap();
        until("both files handed on", || lock(&got).len() == 2).await;
        let names: Vec<String> = lock(&got)
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert!(names.contains(&"os.iso.fuselane".to_string()));
        assert!(names.contains(&"os.iso.fuselane-handoff".to_string()));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn copied_text_goes_to_another_computer_and_only_a_trusted_one_copies_it() {
        let a = side("Maya's MacBook Air").await;
        let b = side("STUDIO-PC").await;
        introduce(&a, &b).await;
        introduce(&b, &a).await;
        let (fa, fb) = (a.n.fingerprint(), b.n.fingerprint());
        until("b to list a", || {
            b.n.view().devices.iter().any(|d| d.fingerprint == fa)
        })
        .await;
        let got: Arc<Mutex<Vec<(String, String, bool)>>> = Arc::default();
        a.n.set_on_text({
            let got = got.clone();
            Arc::new(move |from, text, trusted| {
                lock(&got).push((from.into(), text.into(), trusted));
            })
        });
        // Not trusted yet: a is asked, sees the text, accepts; nothing is auto-copied.
        a.n.set_everyone(true).await;
        let sending = {
            let b = b.n.clone();
            let fa = fa.clone();
            crate::rt::spawn(async move { b.send_text(&fa, "ssh studio@192.168.1.9").await })
        };
        until("the request", || a.n.view().request.is_some()).await;
        let req = a.n.view().request.unwrap();
        assert_eq!(req.text.as_deref(), Some("ssh studio@192.168.1.9"));
        a.n.answer(req.id, true, true).unwrap();
        sending.await.unwrap().unwrap();
        until("the text", || lock(&got).len() == 1).await;
        assert_eq!(
            lock(&got)[0],
            ("STUDIO-PC".into(), "ssh studio@192.168.1.9".into(), false)
        );
        assert!(
            a.n.view()
                .transfers
                .iter()
                .any(|t| t.text.as_deref() == Some("ssh studio@192.168.1.9"))
        );
        assert!(
            b.n.view()
                .transfers
                .iter()
                .any(|t| t.state == "done" && t.text.is_some())
        );
        // Trusted now (the box was ticked): the next text is copied without asking.
        a.n.set_everyone(false).await;
        b.n.send_text(&fa, "second").await.unwrap();
        until("the second text", || lock(&got).len() == 2).await;
        assert!(lock(&got)[1].2, "trusted, so copied");
        assert!(a.n.view().request.is_none());
        let _ = fb;
        // Nothing to send is refused before anything goes out.
        assert_eq!(
            b.n.send_text(&fa, "  ").await.unwrap_err().code,
            "nothing-to-send"
        );
    }

    /// `from` sends `to` one file and `to` accepts and trusts it.
    async fn trust(from: &Side, to: &Side) {
        let ft = to.n.fingerprint();
        until("listed", || {
            from.n.view().devices.iter().any(|d| d.fingerprint == ft)
        })
        .await;
        to.n.set_everyone(true).await;
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("hello.txt");
        std::fs::write(&f, "hi").unwrap();
        from.n
            .send(&ft, vec![f.display().to_string()])
            .await
            .unwrap();
        until("asked", || to.n.view().request.is_some()).await;
        let id = to.n.view().request.unwrap().id;
        to.n.answer(id, true, true).unwrap();
        until("trusted and arrived", || {
            !to.n.view().trusted.is_empty()
                && to.n.view().transfers.iter().any(|t| t.state == "done")
        })
        .await;
        to.n.set_everyone(false).await;
    }

    fn announcement(fp: &str, alias: &str) -> fuselane_nearby::proto::Announcement {
        fuselane_nearby::proto::Announcement {
            info: fuselane_nearby::proto::DeviceInfo {
                alias: alias.into(),
                version: "2.0".into(),
                device_model: None,
                device_type: None,
                fingerprint: fp.into(),
                port: 53317,
                protocol: "https".into(),
                download: false,
            },
            announce: false,
        }
    }

    /// Announcements are unauthenticated LAN packets: a flood of new devices
    /// must not grow the list without end, and a trusted device that was just
    /// heard can't be moved to another address by someone else's packet.
    #[tokio::test]
    async fn announcements_cant_flood_the_list_or_move_a_trusted_device() {
        let me = side("Desk").await;
        for i in 0..1000 {
            let from: SocketAddr = format!("10.0.{}.{}:53317", i / 250, i % 250 + 1)
                .parse()
                .unwrap();
            me.n.heard(from, announcement(&format!("FP{i:04}"), "Spam"));
        }
        assert!(
            lock(&me.n.devices).len() <= MAX_DEVICES,
            "the list grew without a cap"
        );

        me.n.trust("TRUSTED01", "Laptop");
        let home: SocketAddr = "192.168.1.20:53317".parse().unwrap();
        me.n.heard(home, announcement("TRUSTED01", "Laptop"));
        let other: SocketAddr = "192.168.1.66:53317".parse().unwrap();
        me.n.heard(other, announcement("TRUSTED01", "Laptop"));
        let addr = lock(&me.n.devices).get("TRUSTED01").map(|s| s.addr.ip());
        assert_eq!(
            addr,
            Some(home.ip()),
            "a trusted device was moved by another packet"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_folder_kept_in_sync_arrives_and_follows_changes() {
        let a = side("Maya's MacBook Air").await;
        let b = side("STUDIO-PC").await;
        introduce(&a, &b).await;
        introduce(&b, &a).await;
        trust(&b, &a).await; // a trusts b (b may send to a)
        trust(&a, &b).await; // b trusts a (b may sync to a)
        let src = tempfile::tempdir().unwrap();
        let notes = src.path().join("Notes");
        std::fs::create_dir_all(notes.join("2026")).unwrap();
        std::fs::write(notes.join("todo.md"), "one").unwrap();
        std::fs::write(notes.join("2026/plan.md"), "two").unwrap();
        let fa = a.n.fingerprint();
        // Only trusted computers.
        assert_eq!(
            b.n.add_sync(&notes.display().to_string(), "not-a-device")
                .unwrap_err()
                .code,
            "sync-trust"
        );
        // The Tauri command is sync, so it runs on the main thread with no Tokio
        // runtime: adding a sync there must not panic (it used to).
        let (n, folder, fp) = (b.n.clone(), notes.display().to_string(), fa.clone());
        std::thread::spawn(move || n.add_sync(&folder, &fp))
            .join()
            .expect("adding a sync from a plain thread must not panic")
            .unwrap();
        let got = a.inbox.path().join("Notes");
        until("the folder", || {
            got.join("2026/plan.md").exists() && got.join("todo.md").exists()
        })
        .await;
        until("up to date", || {
            b.n.view()
                .syncs
                .first()
                .is_some_and(|s| s.state == "up-to-date")
        })
        .await;
        assert_eq!(b.n.view().syncs[0].files, 2);
        // An edit goes across; unchanged files aren't sent again.
        std::thread::sleep(std::time::Duration::from_millis(1100));
        std::fs::write(notes.join("todo.md"), "one, done").unwrap();
        b.n.sync_round(true).await;
        until("the edit", || {
            std::fs::read_to_string(got.join("todo.md")).unwrap_or_default() == "one, done"
        })
        .await;
        assert_eq!(
            std::fs::read_dir(&got).unwrap().count(),
            2,
            "replaced, not numbered"
        );
        let id = b.n.view().syncs[0].id;
        b.n.remove_sync(id);
        assert!(b.n.view().syncs.is_empty());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn the_phone_page_has_a_link_a_code_and_offers() {
        let no_net = side("Laptop").await;
        assert_eq!(
            no_net.n.set_phone(true).await.unwrap_err().code,
            "nearby-no-network"
        );

        let state = tempfile::tempdir().unwrap();
        let inbox = tempfile::tempdir().unwrap();
        let store = Arc::new(fuselane_core::Store::open(&state.path().join("db")).unwrap());
        let n = Nearby::new(
            store,
            state.path().to_path_buf(),
            inbox.path().to_path_buf(),
            Arc::new(|| vec![Ipv4Addr::LOCALHOST]),
            Arc::new(|_| {}),
            "Laptop".into(),
            54_950,
        );
        n.start().await.unwrap();
        let v = n.set_phone(true).await.unwrap();
        let phone = v.phone.unwrap();
        assert!(phone.url.starts_with("http://127.0.0.1:") && phone.url.contains("/p/"));
        assert!(phone.qr.contains("<svg"), "a QR code to show");
        assert!(phone.phones.is_empty());
        let f = inbox.path().join("offer.txt");
        std::fs::write(&f, b"for the phone").unwrap();
        let path = f.display().to_string();
        let gone = |r: Result<NearbyView, UiError>| r.unwrap_err().code;
        assert_eq!(gone(n.phone_text(None, "hi").await), "phone-gone");
        assert_eq!(
            gone(n.phone_send(None, vec![path.clone()]).await),
            "phone-gone"
        );
        // Showing the code again keeps the link the phones came by.
        let again = n.set_phone(true).await.unwrap().phone.unwrap();
        assert_eq!(again.url, phone.url);

        let copied: Arc<Mutex<Vec<(String, String, bool)>>> = Arc::default();
        n.set_on_text({
            let copied = copied.clone();
            Arc::new(move |from, text, trusted| {
                lock(&copied).push((from.into(), text.into(), trusted))
            })
        });
        let a = phone_joins(&phone.url, "(iPhone)").await;
        let b = phone_joins(&phone.url, "(Linux; Android 16; K) Mobile").await;
        let phones = n.view().phone.unwrap().phones;
        let names: Vec<&str> = phones.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["iPhone", "Android phone"]);
        let (pa, pb) = (phones[0].id.clone(), phones[1].id.clone());

        // Text from a phone is its own row, never put on the clipboard by itself.
        let body = "ssh studio@192.168.1.9";
        let out = phone_says(&phone.url, &a, body).await;
        assert!(out.starts_with("HTTP/1.1 200"), "{out}");
        assert_eq!(
            lock(&copied).as_slice(),
            [("iPhone".to_string(), body.to_string(), false)]
        );
        let row = n
            .view()
            .transfers
            .into_iter()
            .find(|t| t.text.as_deref() == Some(body))
            .unwrap();
        assert_eq!((row.peer.as_deref(), row.direction), (Some(&*pa), "in"));
        assert!(row.at > 1_700_000_000_000);

        // To one phone: only that one hears it. To all: one row each, one group.
        n.phone_text(Some(pb.clone()), "just you").await.unwrap();
        n.phone_text(None, "everyone").await.unwrap();
        let heard = phone_gets(&phone.url, &a, "/poll").await;
        assert!(heard.contains("everyone") && !heard.contains("just you"));
        let heard = phone_gets(&phone.url, &b, "/poll").await;
        assert!(heard.contains("everyone") && heard.contains("just you"));
        let all: Vec<TransferView> = n
            .view()
            .transfers
            .into_iter()
            .filter(|t| t.text.as_deref() == Some("everyone"))
            .collect();
        assert_eq!(all.len(), 2);
        assert!(all[0].group.is_some() && all[0].group == all[1].group);
        assert_eq!(gone(n.phone_text(None, " \n").await), "send-text-empty");
        assert_eq!(
            gone(n.phone_text(None, &"a".repeat(64 * 1024 + 1)).await),
            "send-text-long"
        );

        // A file waits on the phone until it's saved, or is taken back.
        let offers = |v: &NearbyView| -> Vec<(String, String, &'static str)> {
            let mut o: Vec<_> = v
                .transfers
                .iter()
                .filter(|t| t.name == "offer.txt")
                .map(|t| (t.id.clone(), t.peer.clone().unwrap(), t.state))
                .collect();
            o.sort();
            o
        };
        let v = n.phone_send(None, vec![path.clone()]).await.unwrap();
        let o = offers(&v);
        assert_eq!(o.len(), 2);
        assert!(o.iter().all(|x| x.2 == "asking"));
        assert_eq!(n.file_path(&o[0].0).unwrap(), f);
        assert_eq!(n.file_path("no-such-row"), None);
        let mine = o.iter().find(|x| x.1 == pa).unwrap().0.clone();
        let theirs = o.iter().find(|x| x.1 == pb).unwrap().0.clone();
        let got = phone_gets(&phone.url, &a, &format!("/file/{mine}")).await;
        assert!(got.ends_with("for the phone"), "{got}");
        let other = phone_gets(&phone.url, &a, &format!("/file/{theirs}")).await;
        assert!(other.starts_with("HTTP/1.1 404"), "{other}");
        n.cancel(&theirs).await;
        let o = offers(&n.view());
        assert_eq!(o.iter().find(|x| x.0 == mine).unwrap().2, "done");
        assert_eq!(o.iter().find(|x| x.0 == theirs).unwrap().2, "cancelled");
        let late = phone_gets(&phone.url, &b, &format!("/file/{theirs}")).await;
        assert!(late.starts_with("HTTP/1.1 404"), "{late}");
        n.clear(&mine).await;
        assert_eq!(offers(&n.view()).len(), 1);
        let missing = n.phone_send(None, vec!["/no/such/file".into()]).await;
        assert_eq!(gone(missing), "send-missing");

        // A name given here shows everywhere, also on rows from before.
        assert_eq!(gone(n.phone_rename(&pa, "  ").await), "phone-name");
        assert_eq!(gone(n.phone_rename("ph-x", "Desk").await), "phone-gone");
        let v = n.phone_rename(&pa, "Front desk").await.unwrap();
        assert!(
            v.transfers
                .iter()
                .filter(|t| t.peer.as_deref() == Some(&*pa))
                .all(|t| t.device == "Front desk")
        );

        // Nobody left, so nobody is guessed to be anybody, and no answer joins two.
        assert!(
            n.view()
                .phone
                .unwrap()
                .phones
                .iter()
                .all(|p| p.maybe.is_none())
        );
        assert_eq!(gone(n.phone_same(&pa, &pb, true).await), "phone-gone");
        assert_eq!(gone(n.phone_same("ph-x", &pb, false).await), "phone-gone");

        // Removing one changes the code; the other stays.
        assert_eq!(gone(n.phone_remove("ph-x").await), "phone-gone");
        let v = n.phone_remove(&pa).await.unwrap().phone.unwrap();
        assert_ne!((&v.url, &v.qr), (&phone.url, &phone.qr));
        assert_eq!(v.phones.len(), 1);
        assert!(
            phone_gets(&phone.url, &a, "/poll")
                .await
                .starts_with("HTTP/1.1 410")
        );
        assert!(
            phone_gets(&phone.url, &b, "/poll")
                .await
                .starts_with("HTTP/1.1 200")
        );
        assert_eq!(gone(n.phone_text(Some(pa), "x").await), "phone-gone");

        // Off: what was waiting is called off, and nothing can be sent.
        n.phone_send(Some(pb), vec![path]).await.unwrap();
        let v = n.set_phone(false).await.unwrap();
        assert!(v.phone.is_none());
        assert!(v.transfers.iter().all(|t| t.state != "asking"));
        assert_eq!(gone(n.phone_text(None, "late").await), "nearby-phone");
    }

    /// Sends a request to the phone page as a browser would; the whole reply.
    async fn phone_asks(url: &str, head: &str, body: &str) -> String {
        let rest = url.trim_start_matches("http://");
        let (host, base) = rest.split_at(rest.find('/').unwrap());
        let head = head.replace("BASE", base);
        let mut tcp = tokio::net::TcpStream::connect(host).await.unwrap();
        let req = format!(
            "{head}Host: x\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        tokio::io::AsyncWriteExt::write_all(&mut tcp, req.as_bytes())
            .await
            .unwrap();
        let mut out = String::new();
        tokio::io::AsyncReadExt::read_to_string(&mut tcp, &mut out)
            .await
            .unwrap();
        out
    }

    async fn phone_joins(url: &str, agent: &str) -> String {
        let head = format!("POST BASE/join HTTP/1.1\r\nUser-Agent: {agent}\r\n");
        let out = phone_asks(url, &head, "{}").await;
        out.lines()
            .find_map(|l| l.strip_prefix("set-cookie: "))
            .and_then(|c| c.split(';').next())
            .unwrap()
            .to_string()
    }

    async fn phone_gets(url: &str, cookie: &str, path: &str) -> String {
        let head = format!("GET BASE{path} HTTP/1.1\r\nCookie: {cookie}\r\n");
        phone_asks(url, &head, "").await
    }

    async fn phone_says(url: &str, cookie: &str, text: &str) -> String {
        let head = format!("POST BASE/text HTTP/1.1\r\nCookie: {cookie}\r\n");
        phone_asks(url, &head, text).await
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn phone_texts_are_kept_to_the_newest_and_files_stay() {
        use fuselane_nearby::web::PageHost;
        let n = side("Desk").await.n;
        let host = PhoneHost(Arc::downgrade(&n));
        host.receiving("ph-1", "f", "keep.jpg", 10);
        for i in 0..PHONE_TEXTS + 20 {
            host.text("ph-1", &format!("m{i}"));
        }
        let v = n.view().transfers;
        let texts: Vec<&str> = v.iter().filter_map(|t| t.text.as_deref()).collect();
        assert_eq!(texts.len(), PHONE_TEXTS);
        assert!(texts.contains(&format!("m{}", PHONE_TEXTS + 19).as_str()));
        assert!(!texts.contains(&"m0"));
        assert!(v.iter().any(|t| t.name == "keep.jpg"));
        host.text("ph-1", &"a".repeat(PHONE_TEXT_BYTES));
        let left = n.view().transfers;
        assert_eq!(left.iter().filter(|t| t.text.is_some()).count(), 1);
    }

    /// The networks a test side has, changed as the test goes.
    fn networks() -> (Arc<Mutex<Vec<Ipv4Addr>>>, Addrs) {
        let now = Arc::new(Mutex::new(Vec::new()));
        let read = now.clone();
        (now, Arc::new(move || lock(&read).clone()))
    }

    /// Whether this machine can join the group on loopback at all (some CI
    /// runners can't); checked on a port of its own.
    fn loopback_multicast() -> bool {
        let port = 54_700 + (std::process::id() % 90) as u16;
        Discovery::start(&[Ipv4Addr::LOCALHOST], port).is_ok()
    }

    fn listening(n: &Nearby) -> bool {
        lock(&n.listener).as_ref().is_some_and(|h| !h.is_finished())
    }

    /// The reported bug: Nearby started before the network was up (it starts
    /// with the app when a computer is trusted) or the network changed, and the
    /// other computer didn't show until Fuselane was quit and opened again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_network_that_comes_after_nearby_started_is_listened_on() {
        let port = 54_900 + (std::process::id() % 90) as u16;
        let (net_a, addrs_a) = networks();
        let (net_b, addrs_b) = networks();
        let a = side_on("Maya's MacBook Air", addrs_a, port).await;
        let b = side_on("STUDIO-PC", addrs_b, port).await;
        // No network yet: said plainly, and nothing listens.
        assert!(a.n.view().problem.is_some_and(|p| p.contains("Wi-Fi")));
        assert!(!listening(&a.n));
        a.n.tick().await;
        assert!(!listening(&a.n), "still no network: nothing to listen on");

        // The network comes: the next tick listens there, with no restart.
        *lock(&net_a) = vec![Ipv4Addr::LOCALHOST];
        *lock(&net_b) = vec![Ipv4Addr::LOCALHOST];
        a.n.tick().await;
        b.n.tick().await;
        if !loopback_multicast() {
            eprintln!("skipped: this machine has no multicast on loopback");
            return;
        }
        assert!(
            listening(&a.n) && listening(&b.n),
            "listening after the tick"
        );
        assert_eq!(
            lock(&a.n.discovery_on).as_deref(),
            Some([Ipv4Addr::LOCALHOST].as_slice())
        );
        assert!(a.n.view().problem.is_none(), "the old problem is cleared");

        // And it hears: b turns on Everyone, a lists b.
        b.n.set_everyone(true).await;
        let fb = b.n.fingerprint();
        let mut heard = false;
        for _ in 0..120 {
            if a.n.view().devices.iter().any(|d| d.fingerprint == fb) {
                heard = true;
                break;
            }
            b.n.tick().await; // re-announces while visible to everyone
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        if !heard {
            eprintln!("skipped: loopback multicast didn't deliver here");
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_listener_that_stopped_is_started_again() {
        let port = 54_800 + (std::process::id() % 90) as u16;
        let (_net, addrs) = networks();
        *lock(&_net) = vec![Ipv4Addr::LOCALHOST];
        let a = side_on("Maya's MacBook Air", addrs, port).await;
        if !loopback_multicast() {
            eprintln!("skipped: this machine has no multicast on loopback");
            return;
        }
        assert!(listening(&a.n));
        // The listener stops (an error on the socket, the computer slept).
        lock(&a.n.listener).as_ref().unwrap().abort();
        until("the listener to stop", || !listening(&a.n)).await;
        a.n.tick().await;
        assert!(listening(&a.n), "the next tick listens again");
        // Nothing changed and it's listening: the tick leaves it alone.
        assert!(!a.n.refresh_discovery().await);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn asking_trusting_and_forgetting_a_device() {
        let a = side("Maya's MacBook Air").await;
        let b = side("STUDIO-PC").await;
        introduce(&a, &b).await;
        let fa = a.n.fingerprint();
        until("b to list a", || {
            b.n.view().devices.iter().any(|d| d.fingerprint == fa)
        })
        .await;
        let listed =
            b.n.view()
                .devices
                .into_iter()
                .find(|d| d.fingerprint == fa)
                .unwrap();
        assert!(listed.fuselane && !listed.trusted);
        assert_eq!(listed.alias, "Maya's MacBook Air");

        let out = tempfile::tempdir().unwrap();
        let file = out.path().join("Holiday video.mov");
        std::fs::write(&file, vec![9u8; 300_000]).unwrap();
        let path = file.display().to_string();

        // Trusted only (the default): an unknown device is refused.
        b.n.send(&fa, vec![path.clone()]).await.unwrap();
        until("a decline", || {
            b.n.view().transfers.iter().any(|t| t.state == "declined")
        })
        .await;
        assert_eq!(std::fs::read_dir(a.inbox.path()).unwrap().count(), 0);

        // Everyone: a asks first.
        a.n.set_everyone(true).await;
        assert!(a.n.view().everyone_for.is_some_and(|s| s > 590));
        b.n.send(&fa, vec![path.clone()]).await.unwrap();
        until("the request", || a.n.view().request.is_some()).await;
        let req = a.n.view().request.unwrap();
        assert_eq!(req.alias, "STUDIO-PC");
        assert_eq!(req.files, vec!["Holiday video.mov"]);
        assert!(req.verified);
        assert!(b.n.view().transfers.iter().any(|t| t.state == "asking"));
        a.n.answer(req.id, true, true).unwrap();
        let saved = a.inbox.path().join("Holiday video.mov");
        until("the file", || {
            saved.exists() && a.n.view().transfers.iter().any(|t| t.state == "done")
        })
        .await;
        assert_eq!(std::fs::read(&saved).unwrap(), vec![9u8; 300_000]);
        assert_eq!(a.n.view().trusted.len(), 1);

        // Trusted now: the next file arrives without asking, even when not visible.
        a.n.set_everyone(false).await;
        std::fs::write(&file, b"second").unwrap();
        b.n.send(&fa, vec![path.clone()]).await.unwrap();
        let second = a.inbox.path().join("Holiday video (2).mov");
        until("the second file", || second.exists()).await;
        assert!(a.n.view().request.is_none());

        // Forgotten: asked again (and refused, since only trusted devices may send).
        let fb = a.n.view().trusted[0].fingerprint.clone();
        a.n.forget(&fb);
        let before =
            b.n.view()
                .transfers
                .iter()
                .filter(|t| t.state == "declined")
                .count();
        b.n.send(&fa, vec![path]).await.unwrap();
        until("a decline", || {
            b.n.view()
                .transfers
                .iter()
                .filter(|t| t.state == "declined")
                .count()
                > before
        })
        .await;
    }
}
