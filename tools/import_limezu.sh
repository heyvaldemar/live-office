#!/bin/sh
# One command from the LimeZu packs you bought to the office in their art:
#
#   tools/import_limezu.sh ~/Downloads/limezu        # a folder with the zips as itch.io gives them (or unpacked)
#   docker compose up -d --build                     # the office now draws with them
#
# Needs (16x16 versions): Modern Office Revamped (Modern_Office_Revamped_v1.2.zip), Modern Interiors
# (moderninteriors-win.zip), Modern User Interface (modernuserinterface-win.zip); Modern Exteriors
# (modernexteriors-win.zip) is optional: the houses across the street and a pigeon on the sill. The free version of
# Modern Interiors is not enough (and is for non-commercial use only). Where to buy them: README, "Art".
#
# Writes web/assets-limezu.js and nothing else. That file is git-ignored and stays on your machine: the licence lets you
# use the art in your projects, never redistribute it, so never commit it, publish it or put it in an image you share.
# Runs tools/build_limezu.py with the local ImageMagick 7 (magick) when there is one, otherwise in a small container
# (tools/limezu.Dockerfile) with no network, as your user, the packs read-only.
set -eu

SRC=${1:-}
if [ -z "$SRC" ] || [ ! -d "$SRC" ]; then
  echo "usage: tools/import_limezu.sh <folder with the LimeZu zips or unpacked folders>" >&2
  exit 2
fi
SRC=$(cd "$SRC" && pwd)
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/limezu.XXXXXX")
trap 'rm -rf "$WORK"' EXIT INT TERM

# only the four packs' own zips: not the free version, not the RPG Maker builds, nothing else in the folder
for z in "$SRC"/*.zip; do
  [ -e "$z" ] || continue
  n=$(basename "$z" .zip)
  case "$(printf '%s' "$n" | tr 'A-Z' 'a-z')" in
    *free*|*rpg_maker*|*rpgmaker*) continue ;;
    modern_office*|moderninteriors*|modernuserinterface*|modernexteriors*) ;;
    *) continue ;;
  esac
  echo "unpacking $n.zip"
  unzip -q -o "$z" -d "$WORK/$n"
done

# a pack's folder is the one that holds its marker file
find_pack() {
  hit=$(find "$WORK" "$SRC" -path "*/$1" -print 2>/dev/null | head -n 1 || true)
  [ -n "$hit" ] && printf '%s\n' "${hit%/"$1"}"
  return 0
}
OFFICE=$(find_pack "2_Modern_Office_Black_Shadow/Modern_Office_Black_Shadow.png")
INTERIORS=$(find_pack "1_Interiors/16x16/Room_Builder_subfiles/Room_Builder_Floors_16x16.png")
UI=$(find_pack "16x16/Modern_UI_Style_1.png")
EXT=$(find_pack "Modern_Exteriors_16x16/ME_Theme_Sorter_16x16/4_Generic_Buildings_16x16.png")

missing=""
[ -n "$OFFICE" ] || missing="$missing Modern Office Revamped,"
[ -n "$INTERIORS" ] || missing="$missing Modern Interiors (full version),"
[ -n "$UI" ] || missing="$missing Modern User Interface,"
if [ -n "$missing" ]; then
  echo "not found in $SRC:${missing%,}" >&2
  echo "nothing was written; the office keeps its built-in art" >&2
  exit 1
fi
echo "Modern Office Revamped: $OFFICE"
echo "Modern Interiors:       $INTERIORS"
echo "Modern User Interface:  $UI"
echo "Modern Exteriors:       ${EXT:-not found (optional: no houses or pigeon in the window)}"

OUT="$ROOT/web/assets-limezu.js"
TMP_OUT="$ROOT/web/.assets-limezu.js.partial"
if command -v magick >/dev/null 2>&1 && magick -version 2>/dev/null | grep -q 'ImageMagick 7' && command -v python3 >/dev/null 2>&1; then
  set -- "$OFFICE" "$INTERIORS" "$TMP_OUT" --ui "$UI"
  [ -n "$EXT" ] && set -- "$@" --ext "$EXT"
  python3 -I "$ROOT/tools/build_limezu.py" "$@"
else
  command -v docker >/dev/null 2>&1 || { echo "needs ImageMagick 7 (magick) and python3, or Docker" >&2; exit 1; }
  docker build -q -t live-office-limezu:local -f "$ROOT/tools/limezu.Dockerfile" "$ROOT/tools" >/dev/null
  set -- --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$ROOT:/repo" -v "$OFFICE:/packs/office:ro" -v "$INTERIORS:/packs/interiors:ro" -v "$UI:/packs/ui:ro"
  [ -n "$EXT" ] && set -- "$@" -v "$EXT:/packs/ext:ro"
  set -- "$@" live-office-limezu:local python3 -I /repo/tools/build_limezu.py /packs/office /packs/interiors \
    /repo/web/.assets-limezu.js.partial --ui /packs/ui
  [ -n "$EXT" ] && set -- "$@" --ext /packs/ext
  docker run "$@"
fi
mv "$TMP_OUT" "$OUT"
echo "wrote web/assets-limezu.js ($(wc -c < "$OUT" | tr -d ' ') bytes): git-ignored, never commit or share it"
echo "now: docker compose up -d --build"
