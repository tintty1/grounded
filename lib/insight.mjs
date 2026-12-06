// What git history knows: which files change together, and how far a change reached compared with the plan.
import { changedFiles, git, matchesAny } from './util.mjs';

// Files that changed in the same commits as `file`. Huge commits (formatting, renames) are skipped as noise.
export function cochange(root, file, { limit = 300, maxCommitFiles = 40 } = {}) {
  const out = git(root, ['log', '--no-merges', `-n${limit}`, '--format=tformat:__C__', '--name-only', '--full-diff', '--', file]);
  const commits = out
    .split('__C__')
    .map((c) => c.split('\n').map((s) => s.trim()).filter(Boolean))
    .filter((c) => c.length);
  const counts = new Map();
  let used = 0;
  for (const files of commits) {
    if (files.length > maxCommitFiles) continue;
    used++;
    for (const f of new Set(files)) if (f !== file) counts.set(f, (counts.get(f) || 0) + 1);
  }
  const partners = [...counts.entries()]
    .map(([f, n]) => ({ file: f, together: n, ratio: used ? n / used : 0 }))
    .sort((a, b) => b.together - a.together || a.file.localeCompare(b.file));
  return { file, commits: used, skipped: commits.length - used, partners };
}

// Compare what changed with what the PR said it would touch, and name frequent partners left untouched.
export function blast(root, { base, planned, minTogether = 3, minRatio = 0.3 }) {
  const changed = changedFiles(root, base);
  const unplanned = changed.filter((f) => !matchesAny(f, planned));
  const untouched = planned.filter((g) => !changed.some((f) => matchesAny(f, [g])));
  const changedSet = new Set(changed);
  const missing = new Map();
  for (const f of changed) {
    const exists = git(root, ['cat-file', '-e', `HEAD:${f}`], { allowFail: true }) !== null;
    if (!exists) continue;
    for (const p of cochange(root, f).partners) {
      if (p.together < minTogether || p.ratio < minRatio || changedSet.has(p.file)) continue;
      const prev = missing.get(p.file);
      if (!prev || prev.ratio < p.ratio) missing.set(p.file, { file: p.file, with: f, together: p.together, ratio: p.ratio });
    }
  }
  return { changed, unplanned, untouched, partners: [...missing.values()].sort((a, b) => b.ratio - a.ratio) };
}
