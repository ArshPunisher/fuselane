#!/bin/sh
# Tests install.sh against a fake local release and a throwaway home: install,
# upgrade, removal, the arm64 packages, and the bad downloads that must change nothing.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rel="$work/release"; bin="$work/bin"
# A home with every character the menu entry has to escape.
home="$work/ho me\$x%y\"z"
mkdir -p "$rel" "$bin" "$home"
asset=Fuselane_9.9.9_linux-x64.AppImage
app="$home/.local/lib/fuselane/Fuselane.AppImage"
entry="$home/.local/share/applications/fuselane-desktop.desktop"
link="$home/.local/bin/fuselane-desktop"
fail() { echo "FAIL: $*" >&2; exit 1; }

sums() { (cd "$rel" && sha256sum Fuselane_* > SHA256SUMS); }
make_release() { # $1 = content marker, $2 = exit code of --version without extracting
  cat > "$rel/$asset" <<APP
#!/bin/sh
case "\$1" in
  --version)
    [ ${2:-0} = 0 ] || [ -n "\${APPIMAGE_EXTRACT_AND_RUN:-}" ] || exit ${2:-0}
    echo "fuselane-desktop $1" ;;
  --appimage-extract)
    for s in 128x128 256x256@2; do
      mkdir -p "squashfs-root/usr/share/icons/hicolor/\$s/apps"
      echo icon > "squashfs-root/usr/share/icons/hicolor/\$s/apps/fuselane-desktop.png"
    done ;;
esac
APP
  sums
}
# Fakes: the processor, and the package manager (records what it was asked).
cat > "$bin/uname" <<'FAKE'
#!/bin/sh
case "$1" in -m) echo "${FAKE_ARCH:-x86_64}" ;; *) echo Linux ;; esac
FAKE
printf '#!/bin/sh\nexec "$@"\n' > "$bin/sudo"
# shellcheck disable=SC2016 # written as is into the fake
printf '#!/bin/sh\necho "$*" > "%s"\n' "$work/apt.log" > "$bin/apt-get"
chmod +x "$bin"/*

run() {
  env -u XDG_DATA_HOME -u XDG_CONFIG_HOME HOME="$home" PATH="$bin:/usr/bin:/bin" \
    FUSELANE_RELEASE_BASE="file://$rel" FUSELANE_VERSION=v9.9.9 sh "$here/install.sh" "$@"
}
refused() { # $1 = expected message, $2 = what it was
  if run >/dev/null 2>"$work/err"; then fail "$2 was installed"; fi
  grep -q "$1" "$work/err" || fail "unclear message for $2: $(cat "$work/err")"
  [ ! -e "$home/.local/lib/fuselane/.Fuselane.AppImage.new" ] || fail "$2 left a file behind"
}

make_release good
run >/dev/null 2>&1 || fail "happy path"
"$app" --version | grep -q good || fail "wrong app installed"
[ "$("$link" --version)" = "fuselane-desktop good" ] || fail "no command in ~/.local/bin"
[ -f "$home/.local/share/icons/hicolor/256x256/apps/fuselane-desktop.png" ] || fail "no icon"
# The entry is the app's own template, with this path escaped (the app's tests
# check the same escaping in Rust).
grep -v '^Exec=' "$entry" > "$work/got"
grep -v '^Exec=' "$here/fuselane-desktop.desktop" > "$work/want"
cmp -s "$work/got" "$work/want" || fail "the menu entry differs from fuselane-desktop.desktop"
want_exec="Exec=\"$work/ho me\\\\\$x%%y\\\\\"z/.local/lib/fuselane/Fuselane.AppImage\" %U"
[ "$(grep '^Exec=' "$entry")" = "$want_exec" ] || fail "bad escaping: $(grep '^Exec=' "$entry")"
if command -v desktop-file-validate >/dev/null 2>&1; then
  desktop-file-validate "$entry" || fail "invalid menu entry"
fi

make_release newer
run >/dev/null 2>&1 || fail "upgrade"
"$app" --version | grep -q newer || fail "upgrade kept the old app"

# None of these may change the installed app.
printf 'x' >> "$rel/$asset"
refused "SHA-256 mismatch" "a corrupted download"
make_release missing; echo "0000  something-else" > "$rel/SHA256SUMS"
refused "no entry" "a download without a checksum"
make_release nofuse 127
refused 'missing FUSE' "an app on a system without FUSE"
printf '#!/bin/sh\nexit 1\n' > "$rel/$asset"; sums
refused "doesn't start" "a broken app"
"$app" --version | grep -q newer || fail "a refused download touched the installed app"

# Another copy (a .deb, say) is never doubled.
printf '#!/bin/sh\n' > "$bin/fuselane-desktop"; chmod +x "$bin/fuselane-desktop"
make_release second
refused "already installed" "a second copy"
rm "$bin/fuselane-desktop"

# Removal takes the app, its entry and its login item, and keeps the data.
mkdir -p "$home/.local/share/fuselane" "$home/.config/autostart"
echo list > "$home/.local/share/fuselane/jobs.db"
echo "Exec=$app --minimized" > "$home/.config/autostart/Fuselane.desktop"
run --uninstall >/dev/null || fail "uninstall"
for f in "$app" "$entry" "$link" "$home/.config/autostart/Fuselane.desktop"; do
  if [ -e "$f" ] || [ -L "$f" ]; then fail "uninstall left $f"; fi
done
[ -f "$home/.local/share/fuselane/jobs.db" ] || fail "uninstall deleted the download list"
if run --uninstall >/dev/null 2>&1; then fail "uninstalled twice"; fi

# arm64 goes through the package manager, with the checked .deb.
echo deb > "$rel/Fuselane_9.9.9_linux-arm64.deb"; sums
FAKE_ARCH=aarch64 run >/dev/null 2>&1 || fail "arm64"
grep -q 'install -y .*/Fuselane_9.9.9_linux-arm64.deb' "$work/apt.log" || fail "arm64 didn't use the .deb"
rm "$work/apt.log"; echo x >> "$rel/Fuselane_9.9.9_linux-arm64.deb"
if FAKE_ARCH=aarch64 run >/dev/null 2>&1; then fail "a corrupted .deb was installed"; fi
[ ! -e "$work/apt.log" ] || fail "a corrupted .deb reached the package manager"
if FAKE_ARCH=riscv64 run >/dev/null 2>&1; then fail "installed on an unknown processor"; fi

echo "install.sh: all cases passed"
