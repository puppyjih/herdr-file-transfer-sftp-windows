#!/bin/sh
# Install Night Desk and Files for this user's Herdr Desktop on macOS or Linux.
set -eu
umask 077

activate=yes
case "$#:${1:-}" in
  0:) ;;
  1:--no-activate) activate=no ;;
  1:--help) echo "Usage: sh install-night-desk.sh [--no-activate]"; exit 0 ;;
  *) echo "Usage: sh install-night-desk.sh [--no-activate]" >&2; exit 2 ;;
esac
fail() { echo "Night Desk: $*" >&2; exit 1; }
src=$(CDPATH= cd -P "$(dirname "$0")" && pwd)
app=${HERDR_APP_HOME:-"$HOME/.config/herdr-app"}
[ -f "$app/layouts/main.json" ] || fail "Open Herdr Desktop once before installing."
app=$(CDPATH= cd -P "$app" && pwd)
[ "$src" != "$app" ] || fail "Extract the package outside the Herdr settings directory."
export HERDR_APP_HOME="$app"
command -v herdr-app >/dev/null 2>&1 || fail "Put herdr-app on PATH first."
mods="files-transfer-windows night-desk-activity night-desk-brand night-desk-pane
night-desk-spaces night-desk-status night-desk-switcher night-desk-projects
night-desk-tabs night-desk-menu night-desk-new-menu night-desk-picker"

# Check all inputs before changing the installation.
for rel in layouts/night-desk.json themes/night-desk.json mods/files-transfer-windows/icons/folder.svg \
  mods/files-transfer-windows/ui/zip.svg mods/files-transfer-windows/archive.py \
  mods/night-desk-activity/portraits/0.png mods/night-desk-status/sessions.py; do
  [ -f "$src/$rel" ] || fail "Incomplete package: $rel"
done
for name in $mods; do
  from="$src/mods/$name"
  to="$app/mods/$name"
  [ -f "$from/main.js" ] && [ -f "$from/mod.json" ] || fail "Incomplete module: $name"
  [ ! -L "$to" ] || fail "Won't overwrite a linked module: $to"
  if [ -e "$to" ]; then
    [ -d "$to" ] || fail "Expected directory: $to"
    [ -z "$(find "$to" -type l -print)" ] || fail "Check links in $to before updating."
  fi
  herdr-app check "$from" || fail "Check failed for $name"
done

mkdir -p "$app/mods" "$app/themes" "$app/data/night-desk-installer"
backup=
for name in $mods; do
  if [ -d "$app/mods/$name" ]; then
    if [ -z "$backup" ]; then
      backup=$(mktemp -d "$app/data/night-desk-installer/backup-sh-XXXXXXXX")
      mkdir "$backup/mods"
      echo "Backup: $backup"
    fi
    cp -RP "$app/mods/$name" "$backup/mods/"
  fi
done
for name in $mods; do
  mkdir -p "$app/mods/$name"
  cp -RP "$src/mods/$name/." "$app/mods/$name/"
done
for rel in themes/night-desk.json layouts/night-desk.json; do
  if [ ! -e "$app/$rel" ] && [ ! -L "$app/$rel" ]; then
    cp "$src/$rel" "$app/$rel"
  fi
done

echo "Night Desk and Files installed in $app"
if [ "$activate" = yes ]; then
  if ! herdr-app do layout.switch --name night-desk; then
    echo "Open Herdr Desktop and choose Settings > Look > night-desk."
  fi
fi
