#!/bin/bash
# Installs enderpearl on Linux, or updates it to this source. Safe to run again at any time.
# The old version keeps running until the new one has been built.
# To take it away: enderpearl --quit, then delete the three files that this script names, and
# ~/.config/autostart/enderpearl.desktop if "Start when I sign in" was ticked.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
trap 'echo; echo "enderpearl was NOT installed. The messages above say why." >&2' ERR

bin="${CARGO_HOME:-$HOME/.cargo}/bin"
share="${XDG_DATA_HOME:-$HOME/.local/share}"

if ! pkg-config --exists webkit2gtk-4.1 gtk-layer-shell-0; then
    echo "Two packages are missing. On CachyOS and Arch:"
    echo "    sudo pacman -S --needed webkit2gtk-4.1 gtk-layer-shell"
    false
fi

echo "[1/4] Building"
cargo build --release --locked

echo "[2/4] Stopping the running version, if there is one"
"${CARGO_TARGET_DIR:-target}/release/enderpearl" --quit
sleep 1

echo "[3/4] Installing $bin/enderpearl"
cargo install --path . --locked --force --quiet

echo "[4/4] Adding enderpearl to the menu: $share/applications/enderpearl.desktop"
echo "      and its icon: $share/icons/hicolor/scalable/apps/enderpearl.svg"
install -Dm644 linux/enderpearl.svg "$share/icons/hicolor/scalable/apps/enderpearl.svg"
mkdir -p "$share/applications"
sed "s|@BIN@|$bin|" linux/enderpearl.desktop > "$share/applications/enderpearl.desktop"

# Beside the terminal, not in it: it goes on when that is closed.
systemd-run --user --collect --quiet --slice=app.slice "$bin/enderpearl" --tray 2>/dev/null ||
    setsid --fork "$bin/enderpearl" --tray </dev/null >/dev/null 2>&1
sleep 2
if ! pgrep -u "$UID" -x enderpearl >/dev/null; then
    echo "It is installed, but it ended right after the start. To see why: $bin/enderpearl --tray"
    exit 1
fi
echo "Done. enderpearl is in the tray. Alt+E opens it."
