#!/usr/bin/env bash
# Link the skills into Claude Code and the grd CLI onto PATH. Only symlinks; never overwrites a real file.
# --hooks also adds the two away-mode hooks to Claude Code's settings.json (a backup is kept next to it);
# they act only while `grd away` is on. --uninstall removes what this script added, hooks included.
#   scripts/install.sh [--dry-run] [--uninstall] [--hooks] [--skills-dir DIR] [--bin-dir DIR]
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SKILLS_DIR="${HOME}/.claude/skills"
BIN_DIR="${HOME}/.local/bin"
DRY=0
UNINSTALL=0
HOOKS=0
SETTINGS="${CLAUDE_CONFIG_DIR:-${HOME}/.claude}/settings.json"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --uninstall) UNINSTALL=1 ;;
    --hooks) HOOKS=1 ;;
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

# The hooks: PreToolUse on AskUserQuestion and Stop, both calling grd. Merged into settings.json, never replacing it.
hooks() {
  local mode="$1"
  if [[ "$mode" == add && ! -f "$SETTINGS" ]]; then run mkdir -p "$(dirname "$SETTINGS")"; [[ $DRY -eq 1 ]] || echo '{}' > "$SETTINGS"; fi
  [[ -f "$SETTINGS" ]] || return 0
  GRD="$REPO/bin/grd.mjs" SETTINGS="$SETTINGS" MODE="$mode" DRY="$DRY" node --input-type=module -e '
    import fs from "node:fs";
    const { GRD, SETTINGS, MODE, DRY } = process.env;
    const conf = JSON.parse(fs.readFileSync(SETTINGS, "utf8") || "{}");
    const ours = (h) => typeof h?.command === "string" && h.command.includes("grd") && /hook (stop|pre-ask)$/.test(h.command);
    const q = (s) => (/^[\w@%+=:,.\/-]+$/.test(s) ? s : JSON.stringify(s));
    const want = { PreToolUse: { matcher: "AskUserQuestion", cmd: `${q(GRD)} hook pre-ask` }, Stop: { cmd: `${q(GRD)} hook stop` } };
    conf.hooks ??= {};
    let before = {};
    try { before = JSON.parse(fs.readFileSync(`${SETTINGS}.bak-grounded`, "utf8")).hooks || {}; } catch {}
    const hadBefore = (event) => Array.isArray(before[event]);
    let changed = false;
    for (const [event, w] of Object.entries(want)) {
      const groups = conf.hooks[event] ?? [];
      const has = groups.some((g) => (g.hooks || []).some(ours));
      if (MODE === "add" && !has) {
        groups.push({ ...(w.matcher ? { matcher: w.matcher } : {}), hooks: [{ type: "command", command: w.cmd, timeout: 10 }] });
        changed = true;
        console.log(`hook    ${event}: ${w.cmd}`);
      } else if (MODE === "add") console.log(`ok      ${event} hook`);
      const emptied = new Set();
      if (MODE === "remove" && has) {
        for (const g of groups) {
          const before = (g.hooks || []).length;
          g.hooks = (g.hooks || []).filter((h) => !ours(h));
          if (before && !g.hooks.length) emptied.add(g);
        }
        changed = true;
        console.log(`removed ${event} hook`);
      }
      const kept = groups.filter((g) => !emptied.has(g));
      // An event the user had before install (even as []) stays: the first backup says which ones they had.
      if (kept.length || (!emptied.size && event in conf.hooks) || hadBefore(event)) conf.hooks[event] = kept;
      else delete conf.hooks[event];
    }
    if (!Object.keys(conf.hooks).length) delete conf.hooks;
    if (changed && DRY !== "1") {
      if (!fs.existsSync(`${SETTINGS}.bak-grounded`)) fs.copyFileSync(SETTINGS, `${SETTINGS}.bak-grounded`);
      fs.writeFileSync(SETTINGS, JSON.stringify(conf, null, 2) + "\n");
      console.log(`settings ${SETTINGS} (backup: ${SETTINGS}.bak-grounded)`);
    } else if (changed) console.log("would write", SETTINGS);
  '
}

if [[ $UNINSTALL -eq 1 ]]; then hooks remove; elif [[ $HOOKS -eq 1 ]]; then hooks add; fi
