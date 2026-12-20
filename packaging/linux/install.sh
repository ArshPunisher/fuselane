#!/bin/sh
# Installs Fuselane on Linux like any other app: menu entry, icon, updates (STEPS 4.4).
#   curl -fsSL https://raw.githubusercontent.com/ArshPunisher/fuselane/main/packaging/linux/install.sh | sh
# To remove it (your downloads and settings stay):
#   curl -fsSL .../install.sh | sh -s -- --uninstall
# x64: the AppImage, for this user only, with no password; the app then updates itself.
# arm64: the .deb or .rpm, through the system's package manager (asks for a password).
# Options (environment):
#   FUSELANE_VERSION=v1.2.0      install that release instead of the newest stable one
#   FUSELANE_RELEASE_BASE=...    download from another base URL (tests)
# The download is checked against the release's SHA256SUMS before anything is installed.
#
# The places and the menu entry are the same as the app's own "Add to apps"
# (apps/desktop/src-tauri/src/app_menu.rs); test-install.sh holds the entry to
# fuselane-desktop.desktop, which the app embeds.
set -eu

repo="ArshPunisher/fuselane"
releases="https://github.com/$repo/releases"
say() { printf '%s\n' "fuselane: $*"; }
die() { printf '%s\n' "fuselane: $*" >&2; exit 1; }

refresh_menu() {
  # Optional caches: desktops also notice new files by themselves.
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database -q "$data/applications" 2>/dev/null || true
  fi
  if [ -f "$data/icons/hicolor/icon-theme.cache" ] && command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -q -t -f "$data/icons/hicolor" 2>/dev/null || true
  fi
}

uninstall() {
  if [ ! -e "$app" ] && [ ! -e "$entry" ]; then
    die "there's no copy installed by this script. If you installed a .deb, .rpm or Flatpak, remove it in your software centre."
  fi
  if [ "$(readlink "$link" 2>/dev/null)" = "$app" ]; then rm -f "$link"; fi
  # Start at login, only if it starts this copy.
  login="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/Fuselane.desktop"
  if [ -f "$login" ] && grep -qF "$app" "$login"; then rm -f "$login"; fi
  rm -f "$app" "$entry" \
    "$data/icons/hicolor/128x128/apps/fuselane-desktop.png" \
    "$data/icons/hicolor/256x256/apps/fuselane-desktop.png"
  rmdir "$dir" 2>/dev/null || true
  refresh_menu
  say "removed. If Fuselane is still open, quit it. Your downloads and settings were kept."
}

# $1 = file name in the release. Leaves it, checked, in $tmp.
fetch() {
  say "downloading Fuselane $version"
  curl -fL --progress-bar "$base/$1" -o "$tmp/$1" || die "couldn't download $1. Check your connection, or see $releases"
  curl -fsSL "$base/SHA256SUMS" -o "$tmp/SHA256SUMS" || die "couldn't download SHA256SUMS."
  want=$(awk -v f="$1" '$2 == f || $2 == "*"f {print $1}' "$tmp/SHA256SUMS")
  [ -n "$want" ] || die "SHA256SUMS has no entry for $1."
  got=$(sha256sum "$tmp/$1" | awk '{print $1}')
  [ "$got" = "$want" ] || die "the download is corrupted or was changed (SHA-256 mismatch). Nothing was installed."
}

install_package() { # arm64: there's no AppImage
  if command -v apt-get >/dev/null 2>&1; then kind=deb
  elif command -v dnf >/dev/null 2>&1 || command -v zypper >/dev/null 2>&1; then kind=rpm
  else die "on arm64 Fuselane comes as a .deb or .rpm, and this system uses neither. See $releases"
  fi
  command -v sudo >/dev/null 2>&1 || die "sudo is missing. Install the .$kind from $releases as an administrator."
  asset="Fuselane_${version}_linux-arm64.$kind"
  fetch "$asset"
  say "installing it with your package manager, which asks for your password"
  if [ "$kind" = deb ]; then
    sudo apt-get install -y "$tmp/$asset" || die "the package manager couldn't install it (see above)."
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y "$tmp/$asset" || die "the package manager couldn't install it (see above)."
  else
    sudo zypper --non-interactive install --allow-unsigned-rpm "$tmp/$asset" || die "the package manager couldn't install it (see above)."
  fi
  say "installed Fuselane $version. Open it from your apps menu."
}

install_appimage() {
  # Two copies would mean two menu entries and two updaters.
  other=$(command -v fuselane-desktop 2>/dev/null || true)
  if [ -n "$other" ] && [ "$(readlink -f "$other")" != "$(readlink -f "$app")" ]; then
    die "Fuselane is already installed ($other). Update it the way you installed it, or remove it first."
  fi
  asset="Fuselane_${version}_linux-x64.AppImage"
  fetch "$asset"

  # Next to its final place, so the last step is one rename: a failure before it
  # leaves an installed copy untouched, and a running copy keeps its own file.
  mkdir -p "$dir"
  cp "$tmp/$asset" "$new"
  chmod 755 "$new"
  if ! "$new" --version >/dev/null 2>&1; then
    if APPIMAGE_EXTRACT_AND_RUN=1 "$new" --version >/dev/null 2>&1; then
      die "your system is missing FUSE, which AppImages need. Install the \"fuse3\" package, then run this again."
    fi
    die "Fuselane doesn't start on this system. It needs Ubuntu 22.04, Fedora 36 or anything newer."
  fi
  (cd "$tmp" && "$new" --appimage-extract 'usr/share/icons/hicolor/*' >/dev/null 2>&1) || true
  icons="$tmp/squashfs-root/usr/share/icons/hicolor"
  [ -f "$icons/128x128/apps/fuselane-desktop.png" ] && [ -f "$icons/256x256@2/apps/fuselane-desktop.png" ] ||
    die "the download doesn't contain Fuselane's icons."

  mkdir -p "$data/applications" "$data/icons/hicolor/128x128/apps" "$data/icons/hicolor/256x256/apps" "$HOME/.local/bin"
  cp "$icons/128x128/apps/fuselane-desktop.png" "$data/icons/hicolor/128x128/apps/fuselane-desktop.png"
  cp "$icons/256x256@2/apps/fuselane-desktop.png" "$data/icons/hicolor/256x256/apps/fuselane-desktop.png"
  mv -f "$new" "$app"
  # Quoted for Exec=, then escaped again as a desktop-file string.
  # shellcheck disable=SC2016 # the $ is a character to escape, not a variable
  exec_path=$(printf '%s' "$app" | sed -e 's/[\\"`$]/\\&/g' -e 's/\\/\\\\/g' -e 's/%/%%/g')
  cat > "$entry" <<ENTRY
[Desktop Entry]
Type=Application
Name=Fuselane
GenericName=Download Manager
Comment=Download over every network at once
Exec="$exec_path" %U
Icon=fuselane-desktop
Terminal=false
StartupNotify=true
StartupWMClass=fuselane-desktop
Categories=Network;FileTransfer;
Keywords=download;downloader;torrent;magnet;
MimeType=application/x-bittorrent;x-scheme-handler/magnet;x-scheme-handler/fuselane;
ENTRY
  # For "fuselane update" and the terminal; someone else's file there is left alone.
  if [ -L "$link" ] || [ ! -e "$link" ]; then ln -sf "$app" "$link"; fi
  refresh_menu
  say "installed Fuselane $version. Open it from your apps menu. If it was open, restart it."
}

# In a function, so a download of this script that's cut short runs nothing.
main() {
  [ "$(uname -s)" = Linux ] || die "this installer is for Linux. See $releases for other systems."
  [ "$(id -u)" -ne 0 ] || die "run this as yourself, without sudo."
  [ -n "${HOME:-}" ] || die "HOME isn't set."
  data=${XDG_DATA_HOME:-$HOME/.local/share}
  dir="$HOME/.local/lib/fuselane"
  app="$dir/Fuselane.AppImage"
  new="$dir/.Fuselane.AppImage.new"
  link="$HOME/.local/bin/fuselane-desktop"
  entry="$data/applications/fuselane-desktop.desktop"

  case "${1:-}" in
    "") ;;
    --uninstall) uninstall; return ;;
    *) die "unknown option $1. The only one is --uninstall." ;;
  esac

  for tool in curl sha256sum awk sed; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool is missing. Install it, then run this again."
  done
  if [ -n "${FUSELANE_VERSION:-}" ]; then
    tag=$FUSELANE_VERSION
  else
    # The newest stable release: GitHub redirects /latest to its tag.
    tag=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$releases/latest") || die "couldn't reach GitHub. Check your connection, or see $releases"
    tag=${tag##*/}
    case "$tag" in v[0-9]*) ;; *) die "couldn't find a release. See $releases" ;; esac
  fi
  version=${tag#v}
  base=${FUSELANE_RELEASE_BASE:-$releases/download/$tag}
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"; rm -f "$new"' EXIT

  case "$(uname -m)" in
    x86_64 | amd64) install_appimage ;;
    aarch64 | arm64) install_package ;;
    *) die "there's no Fuselane for this processor ($(uname -m)). It needs x64 or arm64." ;;
  esac
}

main "$@"
