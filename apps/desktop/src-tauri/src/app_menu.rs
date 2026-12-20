//! "Add to apps" for the AppImage (STEPS 4.4). An AppImage is one file that runs from
//! wherever it was saved and never shows in the apps menu, so the window offers, once, to
//! put it there: a copy in `~/.local/lib/fuselane`, a menu entry and icons, all in the
//! person's own folders (no password). `packaging/linux/install.sh` writes the same files.
//!
//! Off everywhere else: packages (.deb, .rpm, AUR, Flatpak) bring their own entry, and
//! macOS and Windows have installers.

use std::io;
use std::path::{Path, PathBuf};

use crate::service::{Service, UiError};

/// Set once the offer was turned down.
const DISMISSED: &str = "app_menu_dismissed";
const ENTRY_NAME: &str = "fuselane-desktop.desktop";
const TEMPLATE: &str = include_str!("../../../../packaging/linux/fuselane-desktop.desktop");
const ICONS: [(&str, &[u8]); 2] = [
    ("128x128", include_bytes!("../icons/128x128.png")),
    ("256x256", include_bytes!("../icons/128x128@2x.png")),
];

/// The person's folders the app goes into.
#[derive(Debug, Clone)]
pub struct Places {
    home: PathBuf,
    /// `~/.local/share`
    data: PathBuf,
    /// `~/.config`
    config: PathBuf,
}

impl Places {
    fn real() -> Option<Places> {
        Some(Places {
            home: dirs::home_dir()?,
            data: dirs::data_dir()?,
            config: dirs::config_dir()?,
        })
    }

    /// Where the installed copy lives.
    fn app(&self) -> PathBuf {
        self.home.join(".local/lib/fuselane/Fuselane.AppImage")
    }

    fn entry(&self) -> PathBuf {
        self.data.join("applications").join(ENTRY_NAME)
    }
}

/// The `.AppImage` file this process runs from. `APPIMAGE` alone isn't proof: a program
/// started from another AppImage (a terminal, say) inherits that one's, so this executable
/// must also be inside the mount `APPDIR` names.
fn from_appimage(
    appimage: Option<PathBuf>,
    appdir: Option<PathBuf>,
    exe: &Path,
) -> Option<PathBuf> {
    let (file, dir) = (appimage?, appdir?);
    let ours = dir.is_absolute() && exe.starts_with(&dir);
    (ours && file.is_absolute() && file.is_file()).then_some(file)
}

fn running_appimage() -> Option<PathBuf> {
    if !cfg!(target_os = "linux") || crate::flatpak::active() {
        return None;
    }
    from_appimage(
        std::env::var_os("APPIMAGE").map(Into::into),
        std::env::var_os("APPDIR").map(Into::into),
        &std::env::current_exe().ok()?,
    )
}

/// The system's own data folders, without the AppImage's mount: its start script puts its
/// own `usr/share` first, which holds an entry no menu ever sees.
fn system_data_dirs() -> Vec<PathBuf> {
    let listed = std::env::var_os("XDG_DATA_DIRS")
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    let mount = std::env::var_os("APPDIR").map(PathBuf::from);
    std::env::split_paths(&listed)
        .filter(|d| d.is_absolute() && mount.as_ref().is_none_or(|m| !d.starts_with(m)))
        .collect()
}

/// Whether some entry already shows Fuselane in the menu: ours, a package's, or one made
/// by a tool such as Gear Lever. Ours counts only while the file it starts is there.
fn in_menu(places: &Places, system: &[PathBuf]) -> bool {
    std::iter::once(&places.data).chain(system).any(|dir| {
        let Ok(files) = std::fs::read_dir(dir.join("applications")) else {
            return false;
        };
        files.flatten().map(|f| f.path()).any(|path| {
            if path == places.entry() {
                return places.app().is_file();
            }
            path.extension().is_some_and(|e| e == "desktop")
                && std::fs::read_to_string(&path).is_ok_and(|text| {
                    text.lines()
                        .any(|l| l.trim() == "StartupWMClass=fuselane-desktop")
                })
        })
    })
}

/// `path` inside the quotes of an `Exec=` line: quoted as the Desktop Entry spec says,
/// then escaped again as a string value, with `%` doubled (it starts a field code).
fn exec_escape(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        match c {
            '\\' => out.push_str(r"\\\\"),
            '"' | '`' | '$' => {
                out.push_str(r"\\");
                out.push(c);
            }
            '%' => out.push_str("%%"),
            c => out.push(c),
        }
    }
    out
}

fn entry_text(app: &Path) -> io::Result<String> {
    // A line break would end the Exec line and start another one.
    let path = app
        .to_str()
        .filter(|p| !p.chars().any(char::is_control))
        .ok_or_else(|| io::Error::other("your home folder's name can't be used in a menu entry"))?;
    Ok(TEMPLATE.replace("@EXEC@", &exec_escape(path)))
}

/// Writes `to` in one step: a failure never leaves half a file in its place.
fn write_whole(to: &Path, fill: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
    let dir = to
        .parent()
        .ok_or_else(|| io::Error::other("no folder to write in"))?;
    std::fs::create_dir_all(dir)?;
    let name = to.file_name().unwrap_or_default().to_string_lossy();
    let temp = dir.join(format!(".{name}.new"));
    let done = fill(&temp).and_then(|()| std::fs::rename(&temp, to));
    if done.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    done
}

/// Puts the AppImage at `file` in the menu and returns the installed copy's path.
fn add(file: &Path, places: &Places) -> io::Result<PathBuf> {
    let app = places.app();
    // Before anything is copied, so a name that can't work leaves nothing behind.
    let entry = entry_text(&app)?;
    if file != app {
        write_whole(&app, |temp| {
            std::fs::copy(file, temp)?;
            make_executable(temp)?;
            // Opened for writing: Windows can't flush a read-only handle (the tests run there).
            std::fs::OpenOptions::new()
                .write(true)
                .open(temp)?
                .sync_all()
        })?;
    }
    for (size, png) in ICONS {
        let icon = format!("icons/hicolor/{size}/apps/fuselane-desktop.png");
        write_whole(&places.data.join(icon), |temp| std::fs::write(temp, png))?;
    }
    // Last: the menu never shows an app that isn't there yet.
    write_whole(&places.entry(), |temp| std::fs::write(temp, entry))?;
    // Extras: the app is in the menu even if these fail.
    if let Err(e) = link_command(&app, &places.home.join(".local/bin/fuselane-desktop")) {
        eprintln!("fuselane: couldn't add the fuselane-desktop command: {e}");
    }
    if let Err(e) = move_login_item(file, &app, &places.config) {
        eprintln!("fuselane: couldn't point start at login to the new copy: {e}");
    }
    Ok(app)
}

#[cfg(unix)]
fn make_executable(file: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755))
}

#[cfg(not(unix))]
fn make_executable(_: &Path) -> io::Result<()> {
    Ok(())
}

/// The `fuselane-desktop` command, for `fuselane update` and the terminal. A real file
/// with that name is someone else's and stays.
#[cfg(unix)]
fn link_command(app: &Path, link: &Path) -> io::Result<()> {
    match std::fs::symlink_metadata(link) {
        Ok(m) if !m.is_symlink() => return Ok(()),
        Ok(_) => std::fs::remove_file(link)?,
        Err(_) => {}
    }
    if let Some(dir) = link.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::os::unix::fs::symlink(app, link)
}

#[cfg(not(unix))]
fn link_command(_: &Path, _: &Path) -> io::Result<()> {
    Ok(())
}

/// Start at login (tauri-plugin-autostart's entry) names the downloaded file, which the
/// person may now delete: point it at the installed copy.
fn move_login_item(from: &Path, app: &Path, config: &Path) -> io::Result<()> {
    let item = config.join("autostart/Fuselane.desktop");
    let text = match std::fs::read_to_string(&item) {
        Ok(t) => t,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let (from, app) = (from.to_string_lossy(), app.to_string_lossy());
    let moved: String = text
        .split_inclusive('\n')
        .map(|l| match l.strip_prefix("Exec=") {
            Some(cmd) => format!("Exec={}", cmd.replacen(&*from, &app, 1)),
            None => l.to_string(),
        })
        .collect();
    if moved == text {
        return Ok(());
    }
    write_whole(&item, |temp| std::fs::write(temp, &moved))
}

/// Optional caches some desktops read; they also notice new files by themselves.
fn refresh(places: &Places) {
    let icons = places.data.join("icons/hicolor");
    let mut commands = vec![(
        "update-desktop-database",
        vec!["-q".into()],
        places.data.join("applications"),
    )];
    if icons.join("icon-theme.cache").is_file() {
        let args = ["-q", "-t", "-f"].map(String::from).to_vec();
        commands.push(("gtk-update-icon-cache", args, icons));
    }
    for (program, args, dir) in commands {
        let _ = std::process::Command::new(program)
            .args(args)
            .arg(dir)
            // The AppImage's own libraries and modules don't fit the system's tools.
            .env_remove("LD_LIBRARY_PATH")
            .env_remove("GDK_PIXBUF_MODULE_FILE")
            .env_remove("GIO_MODULE_DIR")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

/// Whether the window should offer it.
pub fn offered(svc: &Service) -> bool {
    let turned_down = svc.store().setting(DISMISSED).ok().flatten();
    turned_down.as_deref() != Some("true")
        && running_appimage().is_some()
        && Places::real().is_some_and(|p| !in_menu(&p, &system_data_dirs()))
}

pub fn dismiss(svc: &Service) -> Result<(), UiError> {
    svc.store().set_setting(DISMISSED, "true").map_err(|e| {
        UiError::new_public(
            "store",
            format!("Fuselane couldn't save that: {e}"),
            Some("Check that your disk has free space, then try again."),
        )
    })
}

/// Adds this copy to the menu; the installed copy's path.
pub fn install() -> Result<PathBuf, UiError> {
    let (Some(file), Some(places)) = (running_appimage(), Places::real()) else {
        return Err(UiError::new_public(
            "app-menu",
            "Fuselane can't find the AppImage it was started from.",
            Some("If you moved or renamed the file, open it again, then try again."),
        ));
    };
    let app = add(&file, &places).map_err(|e| {
        UiError::new_public(
            "app-menu",
            format!("Fuselane couldn't be added to your apps: {e}"),
            Some("Check that your disk has free space, then try again."),
        )
    })?;
    refresh(&places);
    Ok(app)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn places(root: &Path) -> Places {
        Places {
            home: root.to_path_buf(),
            data: root.join(".local/share"),
            config: root.join(".config"),
        }
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn only_a_process_inside_the_mount_is_an_appimage() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("Fuselane.AppImage");
        std::fs::write(&file, "x").unwrap();
        let mount = dir.path().join("mount");
        let exe = mount.join("usr/bin/fuselane-desktop");
        let found = |f: &Path, m: &Path, e: &Path| from_appimage(Some(f.into()), Some(m.into()), e);
        assert_eq!(found(&file, &mount, &exe), Some(file.clone()));
        // Started from another AppImage's terminal: its variables, not ours.
        assert_eq!(
            found(&file, &mount, Path::new("/usr/bin/fuselane-desktop")),
            None
        );
        // Moved or deleted since it was started.
        assert_eq!(found(&dir.path().join("gone"), &mount, &exe), None);
        assert_eq!(from_appimage(None, Some(mount), &exe), None);
        assert_eq!(from_appimage(Some(file), None, &exe), None);
    }

    #[test]
    fn adding_installs_a_copy_an_entry_and_icons_and_then_it_is_in_the_menu() {
        let dir = tempfile::tempdir().unwrap();
        let p = places(dir.path());
        let file = dir.path().join("Downloads/Fuselane_1.AppImage");
        write(&file, "one");
        assert!(!in_menu(&p, &[]));

        let app = add(&file, &p).unwrap();
        assert_eq!(std::fs::read_to_string(&app).unwrap(), "one");
        assert!(file.is_file(), "the download is the person's to delete");
        assert!(in_menu(&p, &[]));
        let entry = std::fs::read_to_string(p.entry()).unwrap();
        assert!(!entry.contains("@EXEC@"));
        for (size, png) in ICONS {
            let icon = format!("icons/hicolor/{size}/apps/fuselane-desktop.png");
            assert_eq!(std::fs::read(p.data.join(icon)).unwrap(), png);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(app.metadata().unwrap().permissions().mode() & 0o777, 0o755);
            let link = dir.path().join(".local/bin/fuselane-desktop");
            assert_eq!(std::fs::read_link(link).unwrap(), app);
        }

        // Again from a newer download, and from the installed copy itself.
        write(&file, "two");
        add(&file, &p).unwrap();
        assert_eq!(std::fs::read_to_string(&app).unwrap(), "two");
        add(&app, &p).unwrap();
        assert_eq!(std::fs::read_to_string(&app).unwrap(), "two");

        // The installed copy was deleted by hand: its entry doesn't count any more.
        std::fs::remove_file(&app).unwrap();
        assert!(!in_menu(&p, &[]));
    }

    #[test]
    fn an_entry_from_a_package_or_another_tool_counts() {
        let dir = tempfile::tempdir().unwrap();
        let p = places(&dir.path().join("home"));
        let system = dir.path().join("usr/share");
        write(
            &system.join("applications/other.desktop"),
            "[Desktop Entry]\nName=Fuselane\n",
        );
        assert!(!in_menu(&p, std::slice::from_ref(&system)));
        let text = "[Desktop Entry]\nStartupWMClass=fuselane-desktop\n";
        write(&system.join("applications/Fuselane.desktop"), text);
        assert!(in_menu(&p, &[system]));
    }

    #[test]
    fn a_failed_copy_leaves_no_entry_and_no_half_file() {
        let dir = tempfile::tempdir().unwrap();
        let p = places(dir.path());
        assert!(add(&dir.path().join("gone.AppImage"), &p).is_err());
        assert!(!p.entry().exists());
        let left = std::fs::read_dir(p.app().parent().unwrap())
            .unwrap()
            .count();
        assert_eq!(left, 0);
    }

    #[test]
    fn the_path_is_escaped_in_the_entry() {
        // The same result as install.sh, which test-install.sh checks.
        let text = entry_text(Path::new("/home/ho me$x%y\"z/F.AppImage")).unwrap();
        assert!(
            text.contains("\nExec=\"/home/ho me\\\\$x%%y\\\\\"z/F.AppImage\" %U\n"),
            "{text}"
        );
        assert_eq!(exec_escape(r"a\b"), r"a\\\\b");
        assert!(entry_text(Path::new("/home/a\nExec=evil/F.AppImage")).is_err());
    }

    #[test]
    fn start_at_login_follows_to_the_installed_copy() {
        let dir = tempfile::tempdir().unwrap();
        let p = places(dir.path());
        let file = dir.path().join("Fuselane.AppImage");
        write(&file, "x");
        let item = p.config.join("autostart/Fuselane.desktop");
        write(
            &item,
            &format!(
                "[Desktop Entry]\nExec={} --minimized\nTerminal=false\n",
                file.display()
            ),
        );
        let app = add(&file, &p).unwrap();
        assert_eq!(
            std::fs::read_to_string(&item).unwrap(),
            format!(
                "[Desktop Entry]\nExec={} --minimized\nTerminal=false\n",
                app.display()
            )
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_real_command_with_our_name_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("fuselane-desktop");
        std::fs::write(&link, "theirs").unwrap();
        link_command(Path::new("/x/F.AppImage"), &link).unwrap();
        assert_eq!(std::fs::read_to_string(&link).unwrap(), "theirs");
    }

    #[test]
    fn turning_it_down_is_remembered() {
        let dir = tempfile::tempdir().unwrap();
        let store = fuselane_core::Store::open(&dir.path().join("db")).unwrap();
        let svc = Service::new(store, dir.path().to_path_buf()).unwrap();
        dismiss(&svc).unwrap();
        assert_eq!(
            svc.store().setting(DISMISSED).unwrap().as_deref(),
            Some("true")
        );
        assert!(!offered(&svc));
    }
}
