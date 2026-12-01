//! Android phones over USB on a Mac (B10.4c, ADR 0014). macOS has no driver
//! for RNDIS, the USB tethering most Android phones use, so the phone charges
//! but never shows up as a network. TetherKit (MIT, by XiaoMiku01) is an
//! open-source driver that runs as an ordinary app; Fuselane fetches it the
//! way it fetches the video helpers (`helpers.rs`):
//!
//! - only when the person asks, from the project's own GitHub release, at a
//!   **pinned version with a pinned SHA-256**, checked again before unpacking;
//! - unpacked to a staging folder, checked to be the app it should be, then
//!   renamed into `<home>/tools/TetherKit.app`;
//! - then opened. TetherKit's own first run asks for the Mac password to
//!   install its helper; Fuselane never asks for it and never runs as root.
//!
//! A copy the person installed (Applications, Homebrew) is used instead.
//! The release builds are Apple silicon only and need macOS 14 or later.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;

use crate::helpers::{Fetch, FetchJob, HelperError, Progress, hex32, sha256_file};
use crate::service::UiError;

/// The pinned release: a new one is a reviewed change (its helper runs as root).
pub const VERSION: &str = "0.1.5";
const URL: &str = "https://github.com/XiaoMiku01/TetherKit/releases/download/v0.1.5/TetherKit-v0.1.5-macos-arm64.zip";
const SHA256: &str = "a27c011546eb6e37378d5a7680e882168763af9bfb18a237529033696ef8a566";
const SIZE: u64 = 2_053_334;

/// The app's folder name, and the only top-level entry taken from the zip.
const APP: &str = "TetherKit.app";
/// Present in every real TetherKit app; checked before a copy is kept or used.
const PROGRAM: &str = "Contents/MacOS/TetherKit";
const BUNDLE_ID: &str = "com.tetherkit.app";
/// The oldest macOS its app runs on (its Info.plist says 14.0).
const MIN_MACOS: u32 = 14;

/// Whether this computer can use the release build.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Support {
    Yes,
    /// Windows and Linux use Android tethering without a driver.
    NotMac,
    /// The release is Apple silicon only.
    Intel,
    /// The app needs macOS 14 or later.
    OldMacos,
}

/// Which builds of TetherKit run where. `macos_major` is None when unknown,
/// and then the app is allowed to try (its own check explains a refusal).
pub fn support_for(os: &str, arch: &str, macos_major: Option<u32>) -> Support {
    match (os, arch) {
        ("macos", "aarch64") if macos_major.is_some_and(|v| v < MIN_MACOS) => Support::OldMacos,
        ("macos", "aarch64") => Support::Yes,
        ("macos", _) => Support::Intel,
        _ => Support::NotMac,
    }
}

/// The major macOS version, from the system's own version file.
fn macos_major() -> Option<u32> {
    let plist = std::fs::read_to_string("/System/Library/CoreServices/SystemVersion.plist").ok()?;
    major_from_plist(&plist)
}

/// `<key>ProductVersion</key><string>15.4.1</string>` → 15.
fn major_from_plist(plist: &str) -> Option<u32> {
    let after = &plist[plist.find("<key>ProductVersion</key>")?..];
    let start = after.find("<string>")? + "<string>".len();
    let version = &after[start..];
    version.split(['.', '<']).next()?.trim().parse().ok()
}

/// What the window shows (polled while a download runs).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TetherKitView {
    pub support: Support,
    /// A usable copy exists (Fuselane's or the person's own).
    pub installed: bool,
    /// The copy is one the person installed (Applications, Homebrew).
    pub theirs: bool,
    /// Being downloaded now.
    pub busy: bool,
    pub done: u64,
    pub total: u64,
    pub version: &'static str,
}

/// Fuselane's copy of TetherKit and the places a person's own copy can be.
pub struct TetherKit {
    /// The tools folder; Fuselane's copy is `<dir>/TetherKit.app`.
    dir: PathBuf,
    fetch: Fetch,
    support: Support,
    /// Copies the person installed, checked in order before Fuselane's own.
    theirs: Vec<PathBuf>,
    /// One download at a time; a second ask waits, then finds it.
    turn: tokio::sync::Mutex<()>,
    progress: Arc<Mutex<Option<(u64, u64)>>>,
    /// The pinned download (tests point it at their own file).
    url: String,
    sha256: String,
}

impl std::fmt::Debug for TetherKit {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TetherKit")
            .field("dir", &self.dir)
            .finish_non_exhaustive()
    }
}

/// Where a copy the person installed would be.
fn their_places(home: Option<&Path>) -> Vec<PathBuf> {
    let mut v = vec![PathBuf::from("/Applications").join(APP)];
    if let Some(h) = home {
        v.push(h.join("Applications").join(APP));
    }
    // Homebrew's formula (Apple silicon prefix, then Intel's).
    v.push(PathBuf::from("/opt/homebrew/opt/tetherkit").join(APP));
    v.push(PathBuf::from("/usr/local/opt/tetherkit").join(APP));
    v
}

/// Whether `app` is a TetherKit app (not just a folder with that name).
fn is_tether_kit(app: &Path) -> bool {
    app.join(PROGRAM).is_file()
        && std::fs::read_to_string(app.join("Contents/Info.plist"))
            .is_ok_and(|p| p.contains(&format!("<string>{BUNDLE_ID}</string>")))
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl TetherKit {
    pub fn new(dir: PathBuf, fetch: Fetch, support: Support, theirs: Vec<PathBuf>) -> TetherKit {
        TetherKit {
            dir,
            fetch,
            support,
            theirs,
            turn: tokio::sync::Mutex::new(()),
            progress: Arc::default(),
            url: URL.to_string(),
            sha256: SHA256.to_string(),
        }
    }

    /// For this computer: the app's tools folder, the real download.
    #[cfg_attr(test, allow(dead_code))]
    pub fn for_app() -> TetherKit {
        let dir = fuselane_core::home::home()
            .unwrap_or_else(|_| std::env::temp_dir().join("fuselane"))
            .join("tools");
        let home = std::env::var_os("HOME").map(PathBuf::from);
        TetherKit::new(
            dir,
            crate::helpers::engine_fetch(),
            support_for(std::env::consts::OS, std::env::consts::ARCH, macos_major()),
            their_places(home.as_deref()),
        )
    }

    // Its tests unpack the app, which only happens on a Unix system.
    #[cfg(all(test, unix))]
    fn with_download(mut self, url: &str, sha256: &str) -> TetherKit {
        self.url = url.to_string();
        self.sha256 = sha256.to_string();
        self
    }

    fn managed(&self) -> PathBuf {
        self.dir.join(APP)
    }

    /// The copy to open: the person's own first, else Fuselane's.
    pub fn locate(&self) -> Option<(PathBuf, bool)> {
        self.theirs
            .iter()
            .find(|p| is_tether_kit(p))
            .map(|p| (p.clone(), true))
            .or_else(|| {
                let m = self.managed();
                is_tether_kit(&m).then_some((m, false))
            })
    }

    pub fn view(&self) -> TetherKitView {
        let found = self.locate();
        let progress = *lock(&self.progress);
        TetherKitView {
            support: self.support,
            installed: found.is_some(),
            theirs: found.is_some_and(|(_, theirs)| theirs),
            busy: progress.is_some(),
            done: progress.map_or(0, |p| p.0),
            total: progress.map_or(0, |p| p.1),
            version: VERSION,
        }
    }

    /// Fetches and unpacks Fuselane's copy (once, however many ask at once).
    pub async fn install(&self) -> Result<PathBuf, HelperError> {
        if self.support != Support::Yes {
            return Err(HelperError::NoBuild);
        }
        let _turn = self.turn.lock().await;
        if let Some((p, _)) = self.locate() {
            return Ok(p); // set up while this ask waited its turn
        }
        *lock(&self.progress) = Some((0, SIZE));
        let made = self.install_now().await;
        *lock(&self.progress) = None;
        if let Err(e) = &made {
            crate::reports::log(&format!("TetherKit not set up: {e}"));
        }
        made
    }

    async fn install_now(&self) -> Result<PathBuf, HelperError> {
        let disk = |e: std::io::Error| HelperError::Disk(e.to_string());
        let sha = hex32(&self.sha256).ok_or(HelperError::Damaged)?;
        std::fs::create_dir_all(&self.dir).map_err(disk)?;
        let staging = self.dir.join(format!(".tetherkit-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&staging);
        std::fs::create_dir_all(&staging).map_err(disk)?;
        let made = self.fetch_and_place(sha, &staging).await;
        let _ = std::fs::remove_dir_all(&staging);
        made
    }

    async fn fetch_and_place(&self, sha: [u8; 32], staging: &Path) -> Result<PathBuf, HelperError> {
        let progress: Progress = {
            let p = self.progress.clone();
            Arc::new(move |done, total| *lock(&p) = Some((done, total.unwrap_or(SIZE))))
        };
        let name = self
            .url
            .rsplit('/')
            .next()
            .unwrap_or("download")
            .to_string();
        let got = (self.fetch)(FetchJob {
            url: self.url.clone(),
            dir: staging.to_path_buf(),
            name,
            sha256: sha,
            progress,
        })
        .await
        .map_err(HelperError::Download)?;
        let out = staging.join("unpacked");
        let out2 = out.clone();
        tokio::task::spawn_blocking(move || unpack_app(&got, sha, &out2))
            .await
            .map_err(|e| HelperError::Disk(e.to_string()))??;
        let app = out.join(APP);
        if !is_tether_kit(&app) {
            return Err(HelperError::Damaged);
        }
        let to = self.managed();
        replace_dir(&app, &to).map_err(|e| HelperError::Disk(e.to_string()))?;
        Ok(to)
    }

    /// Opens TetherKit so the person can connect the phone.
    pub fn open(&self) -> Result<(), UiError> {
        let Some((app, _)) = self.locate() else {
            return Err(UiError::new_public(
                "tetherkit-missing",
                "TetherKit isn't set up on this Mac yet.",
                Some("Press Set up Android over USB first."),
            ));
        };
        let mut cmd = std::process::Command::new("open");
        cmd.arg(&app);
        match cmd.status() {
            Ok(s) if s.success() => Ok(()),
            _ => Err(UiError::new_public(
                "tetherkit-open",
                "macOS didn't open TetherKit.",
                Some(
                    "Open it from your Applications or the Fuselane tools folder, or press Set up again.",
                ),
            )),
        }
    }
}

/// Plain words for a setup that didn't finish.
pub fn setup_error(e: &HelperError) -> UiError {
    match e {
        HelperError::NoBuild | HelperError::NotAllowed => UiError::new_public(
            "tetherkit-no-build",
            "TetherKit has no build for this Mac. It needs a Mac with Apple silicon and macOS 14 or later.",
            Some(
                "An iPhone works over USB without it, and Android phones from the Pixel 6 on often do too.",
            ),
        ),
        HelperError::Download(_) => UiError::new_public(
            "tetherkit-download",
            "Fuselane couldn't download TetherKit.",
            Some("Check that this Mac is online, then press Try again. It's needed only once."),
        ),
        HelperError::Damaged => UiError::new_public(
            "tetherkit-damaged",
            "The TetherKit download didn't match its published checksum, so Fuselane didn't use it.",
            Some("Press Try again in a few minutes. If it keeps happening, report a problem."),
        ),
        HelperError::Disk(_) => UiError::new_public(
            "tetherkit-disk",
            "Fuselane couldn't save TetherKit in its folder.",
            Some("Make some free space on this Mac, then press Try again."),
        ),
        HelperError::WontRun(_) => UiError::new_public(
            "tetherkit-blocked",
            "TetherKit was downloaded but macOS won't open it.",
            Some("Allow it in System Settings, Privacy and Security, then press Open TetherKit."),
        ),
    }
}

/// Checks the zip against its pinned hash, then writes `TetherKit.app` (and
/// nothing else) into `out`. Symlinks are kept, as the app's libraries need
/// them, but only ones that name a file in the same folder.
fn unpack_app(got: &Path, sha: [u8; 32], out: &Path) -> Result<(), HelperError> {
    use std::io::Read;
    let disk = |e: std::io::Error| HelperError::Disk(e.to_string());
    if sha256_file(got).map_err(disk)? != sha {
        return Err(HelperError::Damaged);
    }
    let file = std::fs::File::open(got).map_err(disk)?;
    let mut zip = zip::ZipArchive::new(file).map_err(|_| HelperError::Damaged)?;
    std::fs::create_dir_all(out).map_err(disk)?;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|_| HelperError::Damaged)?;
        let Some(rel) = entry.enclosed_name() else {
            return Err(HelperError::Damaged);
        };
        if rel.components().next().and_then(|c| c.as_os_str().to_str()) != Some(APP) {
            continue; // only the app comes out of the zip
        }
        let to = out.join(&rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&to).map_err(disk)?;
            continue;
        }
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent).map_err(disk)?;
        }
        if entry.is_symlink() {
            let mut target = String::new();
            entry
                .read_to_string(&mut target)
                .map_err(|_| HelperError::Damaged)?;
            if !sibling_name(&target) {
                return Err(HelperError::Damaged);
            }
            link(&target, &to).map_err(disk)?;
            continue;
        }
        let mode = entry.unix_mode().unwrap_or(0o644);
        let mut f = std::fs::File::create(&to).map_err(disk)?;
        std::io::copy(&mut entry, &mut f).map_err(disk)?;
        f.sync_all().map_err(disk)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = if mode & 0o111 != 0 { 0o755 } else { 0o644 };
            std::fs::set_permissions(&to, std::fs::Permissions::from_mode(mode)).map_err(disk)?;
        }
        #[cfg(not(unix))]
        let _ = mode;
    }
    let _ = std::fs::remove_file(got);
    Ok(())
}

/// A symlink target that stays in its own folder: a plain file name.
fn sibling_name(target: &str) -> bool {
    !target.is_empty() && target != "." && target != ".." && !target.contains(['/', '\\', '\0'])
}

#[cfg(unix)]
fn link(target: &str, at: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, at)
}

/// Only macOS uses the app; elsewhere a link is a copy of nothing useful.
#[cfg(not(unix))]
fn link(_target: &str, _at: &Path) -> std::io::Result<()> {
    Ok(())
}

/// Puts the new app folder in place of any old one.
fn replace_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    let old = to.with_extension("app.old");
    let _ = std::fs::remove_dir_all(&old);
    let had = to.exists();
    if had {
        std::fs::rename(to, &old)?;
    }
    if let Err(e) = std::fs::rename(from, to) {
        // The copy that was there stays usable.
        if had {
            let _ = std::fs::rename(&old, to);
        }
        return Err(e);
    }
    let _ = std::fs::remove_dir_all(&old);
    Ok(())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use std::io::Write;
    #[cfg(unix)]
    use std::sync::atomic::{AtomicUsize, Ordering};

    const PLIST: &str = "<plist><dict><key>CFBundleIdentifier</key><string>com.tetherkit.app</string></dict></plist>";

    /// A zip shaped like the real release, plus whatever `extra` adds.
    fn release(path: &Path, extra: impl FnOnce(&mut zip::ZipWriter<std::fs::File>)) {
        let mut z = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        let file = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        z.add_directory("TetherKit.app/Contents/MacOS/", file)
            .unwrap();
        z.start_file(
            "TetherKit.app/Contents/MacOS/TetherKit",
            file.unix_permissions(0o755),
        )
        .unwrap();
        z.write_all(b"program").unwrap();
        z.start_file("TetherKit.app/Contents/Info.plist", file)
            .unwrap();
        z.write_all(PLIST.as_bytes()).unwrap();
        z.start_file("TetherKit.app/Contents/Frameworks/libtk.0.1.5.dylib", file)
            .unwrap();
        z.write_all(b"library").unwrap();
        z.add_symlink(
            "TetherKit.app/Contents/Frameworks/libtk.dylib",
            "libtk.0.1.5.dylib",
            file,
        )
        .unwrap();
        extra(&mut z);
        z.finish().unwrap();
    }

    #[cfg(unix)]
    fn hex(b: [u8; 32]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    /// A fake download of `file` that counts how often it's asked.
    #[cfg(unix)]
    fn serve(file: PathBuf, count: Arc<AtomicUsize>) -> Fetch {
        Arc::new(move |job: FetchJob| {
            let (file, count) = (file.clone(), count.clone());
            Box::pin(async move {
                count.fetch_add(1, Ordering::SeqCst);
                assert!(job.url.starts_with("https://"));
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                (job.progress)(5, Some(10));
                let to = job.dir.join(&job.name);
                std::fs::copy(&file, &to).map_err(|e| e.to_string())?;
                Ok(to)
            })
        })
    }

    #[test]
    fn only_apple_silicon_macs_on_macos_14_or_later_get_the_build() {
        assert_eq!(support_for("macos", "aarch64", Some(26)), Support::Yes);
        assert_eq!(support_for("macos", "aarch64", Some(14)), Support::Yes);
        assert_eq!(support_for("macos", "aarch64", Some(13)), Support::OldMacos);
        assert_eq!(support_for("macos", "aarch64", None), Support::Yes);
        assert_eq!(support_for("macos", "x86_64", Some(15)), Support::Intel);
        assert_eq!(support_for("windows", "x86_64", None), Support::NotMac);
        assert_eq!(support_for("linux", "aarch64", None), Support::NotMac);
    }

    #[test]
    fn reads_the_major_version_from_the_system_version_file() {
        let p = "<dict>\n\t<key>ProductName</key>\n\t<string>macOS</string>\n\t<key>ProductVersion</key>\n\t<string>15.4.1</string>\n</dict>";
        assert_eq!(major_from_plist(p), Some(15));
        assert_eq!(
            major_from_plist("<key>ProductVersion</key><string>27</string>"),
            Some(27)
        );
        assert_eq!(major_from_plist("<dict></dict>"), None);
    }

    #[test]
    fn the_pin_is_one_https_release_with_a_full_hash() {
        assert!(URL.starts_with("https://github.com/XiaoMiku01/TetherKit/releases/download/"));
        assert!(URL.contains(VERSION));
        assert!(hex32(SHA256).is_some());
        assert_eq!(SHA256, SHA256.to_ascii_lowercase());
        const { assert!(SIZE > 1_000_000 && SIZE < 30_000_000) };
    }

    #[test]
    fn symlinks_may_only_name_a_file_beside_them() {
        assert!(sibling_name("libtetherkit.0.1.5.dylib"));
        for bad in [
            "",
            ".",
            "..",
            "../../etc/passwd",
            "/usr/lib/x",
            "a/b",
            "a\\b",
        ] {
            assert!(!sibling_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_download_that_does_not_match_its_hash_is_never_unpacked() {
        let dir = tempfile::tempdir().unwrap();
        let got = dir.path().join("tk.zip");
        release(&got, |_| {});
        let out = dir.path().join("out");
        assert_eq!(unpack_app(&got, [0; 32], &out), Err(HelperError::Damaged));
        assert!(!out.exists());
    }

    #[cfg(unix)]
    #[test]
    fn only_the_app_comes_out_with_its_links_and_program_bits() {
        let dir = tempfile::tempdir().unwrap();
        let got = dir.path().join("tk.zip");
        release(&got, |z| {
            let o = zip::write::SimpleFileOptions::default();
            z.start_file("README.txt", o).unwrap();
            z.write_all(b"not wanted").unwrap();
        });
        let out = dir.path().join("out");
        unpack_app(&got, sha256_file(&got).unwrap(), &out).unwrap();
        let app = out.join(APP);
        assert!(is_tether_kit(&app));
        assert!(!out.join("README.txt").exists());
        let link = app.join("Contents/Frameworks/libtk.dylib");
        assert_eq!(
            std::fs::read_link(&link).unwrap(),
            PathBuf::from("libtk.0.1.5.dylib")
        );
        assert_eq!(std::fs::read(&link).unwrap(), b"library");
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &str| std::fs::metadata(app.join(p)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(PROGRAM), 0o755);
        assert_eq!(mode("Contents/Info.plist"), 0o644);
    }

    #[test]
    fn a_link_that_points_out_of_its_folder_refuses_the_whole_download() {
        let dir = tempfile::tempdir().unwrap();
        let got = dir.path().join("tk.zip");
        release(&got, |z| {
            let o = zip::write::SimpleFileOptions::default();
            z.add_symlink("TetherKit.app/Contents/evil", "../../../../etc/passwd", o)
                .unwrap();
        });
        let out = dir.path().join("out");
        assert_eq!(
            unpack_app(&got, sha256_file(&got).unwrap(), &out),
            Err(HelperError::Damaged)
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn set_up_once_checked_and_put_in_place_then_found() {
        let src = tempfile::tempdir().unwrap();
        let zip = src.path().join("TetherKit.zip");
        release(&zip, |_| {});
        let sha = hex(sha256_file(&zip).unwrap());
        let tools = tempfile::tempdir().unwrap();
        let count = Arc::new(AtomicUsize::new(0));
        let tk = TetherKit::new(
            tools.path().join("tools"),
            serve(zip, count.clone()),
            Support::Yes,
            vec![tools.path().join("nowhere").join(APP)],
        )
        .with_download("https://example.invalid/TetherKit.zip", &sha);
        assert!(!tk.view().installed);
        let (a, b) = tokio::join!(tk.install(), tk.install());
        assert_eq!(a.unwrap(), b.unwrap());
        assert_eq!(count.load(Ordering::SeqCst), 1, "two asks, one download");
        let v = tk.view();
        assert!(v.installed && !v.theirs && !v.busy);
        // Nothing half-made is left beside it.
        let left: Vec<_> = std::fs::read_dir(tools.path().join("tools"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left, vec![std::ffi::OsString::from(APP)]);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_copy_the_person_installed_is_used_and_nothing_is_downloaded() {
        let tools = tempfile::tempdir().unwrap();
        let theirs = tools.path().join("Applications").join(APP);
        std::fs::create_dir_all(theirs.join("Contents/MacOS")).unwrap();
        std::fs::write(theirs.join(PROGRAM), b"x").unwrap();
        std::fs::write(theirs.join("Contents/Info.plist"), PLIST).unwrap();
        let count = Arc::new(AtomicUsize::new(0));
        let tk = TetherKit::new(
            tools.path().join("tools"),
            serve(tools.path().join("none"), count.clone()),
            Support::Yes,
            vec![theirs.clone()],
        );
        assert_eq!(tk.locate(), Some((theirs.clone(), true)));
        assert_eq!(tk.install().await.unwrap(), theirs);
        assert_eq!(count.load(Ordering::SeqCst), 0);
        assert!(tk.view().theirs);
    }

    #[test]
    fn a_folder_merely_named_tetherkit_does_not_count() {
        let dir = tempfile::tempdir().unwrap();
        let fake = dir.path().join(APP);
        std::fs::create_dir_all(fake.join("Contents/MacOS")).unwrap();
        std::fs::write(fake.join(PROGRAM), b"x").unwrap();
        std::fs::write(
            fake.join("Contents/Info.plist"),
            "<string>com.other</string>",
        )
        .unwrap();
        assert!(!is_tether_kit(&fake));
    }

    #[tokio::test]
    async fn no_build_offline_and_tampered_each_say_so() {
        let tools = tempfile::tempdir().unwrap();
        let offline: Fetch = Arc::new(|_| Box::pin(async { Err("no network".to_string()) }));
        let intel = TetherKit::new(tools.path().into(), offline.clone(), Support::Intel, vec![]);
        assert_eq!(intel.install().await, Err(HelperError::NoBuild));
        let tk = TetherKit::new(tools.path().into(), offline, Support::Yes, vec![]);
        assert_eq!(
            tk.install().await,
            Err(HelperError::Download("no network".into()))
        );
        assert!(!tk.view().busy, "progress clears after a failure");
        for e in [
            HelperError::NoBuild,
            HelperError::Download(String::new()),
            HelperError::Damaged,
            HelperError::Disk(String::new()),
            HelperError::WontRun(String::new()),
        ] {
            let ui = setup_error(&e);
            assert!(
                ui.code.starts_with("tetherkit-") && ui.hint.is_some(),
                "{e:?}"
            );
        }
    }

    /// The real release over the real network, checked and unpacked like the
    /// app does. Run by hand on a Mac:
    /// `cargo test -p fuselane-desktop -- --ignored the_real_tetherkit`.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "downloads the real TetherKit"]
    async fn the_real_tetherkit_downloads_checks_and_unpacks() {
        let tools = tempfile::tempdir().unwrap();
        let tk = TetherKit::new(
            tools.path().into(),
            crate::helpers::engine_fetch(),
            Support::Yes,
            vec![],
        );
        let app = tk.install().await.unwrap();
        assert!(is_tether_kit(&app));
        assert!(app.join("Contents/Frameworks/libusb-1.0.0.dylib").is_file());
        assert!(app.join("Contents/Frameworks/libtetherkit.dylib").exists());
    }

    #[test]
    fn a_swap_that_fails_keeps_the_copy_that_was_there() {
        let d = tempfile::tempdir().unwrap();
        let to = d.path().join(APP);
        std::fs::create_dir(&to).unwrap();
        std::fs::write(to.join("works"), "yes").unwrap();
        assert!(replace_dir(&d.path().join("missing"), &to).is_err());
        assert_eq!(std::fs::read_to_string(to.join("works")).unwrap(), "yes");
    }
}
