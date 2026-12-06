#!/usr/bin/env bash
# Link the skills into Claude Code and the grd CLI onto PATH. Only symlinks; never overwrites a real file.
#   scripts/install.sh [--dry-run] [--uninstall] [--skills-dir DIR] [--bin-dir DIR]
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKILLS_DIR="${HOME}/.claude/skills"
BIN_DIR="${HOME}/.local/bin"
DRY=0
UNINSTALL=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --uninstall) UNINSTALL=1 ;;
    --skills-dir) SKILLS_DIR="$2"; shift ;;
    --bin-dir) BIN_DIR="$2"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

run() { if [[ $DRY -eq 1 ]]; then echo "would: $*"; else "$@"; fi; }

link() {
  local src="$1" dst="$2"
  if [[ -L "$dst" ]]; then
    if [[ "$(readlink "$dst")" == "$src" ]]; then echo "ok      $dst"; return; fi
    echo "skip    $dst (a link to $(readlink "$dst"), not ours)"; return
  fi
  if [[ -e "$dst" ]]; then echo "skip    $dst (a real file or folder is there)"; return; fi
  run mkdir -p "$(dirname "$dst")"
  run ln -s "$src" "$dst"
  [[ $DRY -eq 1 ]] || echo "linked  $dst -> $src"
}

unlink_ours() {
  local src="$1" dst="$2"
  if [[ -L "$dst" && "$(readlink "$dst")" == "$src" ]]; then run rm "$dst"; [[ $DRY -eq 1 ]] || echo "removed $dst"; fi
}

node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [[ "$node_major" -lt 22 ]]; then echo "needs Node 22 or newer (found ${node_major})" >&2; exit 1; fi

for skill in "$REPO"/skills/*/; do
  name="$(basename "$skill")"
  if [[ $UNINSTALL -eq 1 ]]; then unlink_ours "${skill%/}" "$SKILLS_DIR/$name"; else link "${skill%/}" "$SKILLS_DIR/$name"; fi
done

if [[ $UNINSTALL -eq 1 ]]; then unlink_ours "$REPO/bin/grd.mjs" "$BIN_DIR/grd"; else link "$REPO/bin/grd.mjs" "$BIN_DIR/grd"; fi

if [[ $UNINSTALL -eq 0 && ":$PATH:" != *":$BIN_DIR:"* ]]; then
  echo "note: $BIN_DIR is not on PATH; add it to use grd"
fi
