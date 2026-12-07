// A cheap secret scan of the diff: obvious key patterns in added lines, and .env files added.
// Finish refuses on a hit unless the author marked it a false positive with a reason.
import crypto from 'node:crypto';
import path from 'node:path';
import { fail, git, nowIso, readJson, writeJson } from './util.mjs';

const PATTERNS = [
  { kind: 'private key', re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/ },
  { kind: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { kind: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { kind: 'Stripe live key', re: /\b[sr]k_live_[0-9a-zA-Z]{20,}\b/ },
  { kind: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: 'API key (sk-...)', re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{32,}\b/ },
  // A value assigned to a secret-looking name. Placeholders (example, <...>, ${...}, xxx) are left alone.
  { kind: 'secret assigned in code', re: /\b(?:api[_-]?key|secret|password|passwd|token)\b\s*[:=]\s*['"](?![^'"]*(?:example|placeholder|changeme|xxx|<|\{\{|\$\{|\$[A-Z_]))[^'"\s]{16,}['"]/i },
];
const ENV_FILE = /(^|\/)\.env(\.[^/]+)?$/;
const ENV_OK = /\.(example|sample|template|dist|test)$/;

const fingerprint = (file, kind, text) => crypto.createHash('sha256').update(`${file}\n${kind}\n${text}`).digest('hex').slice(0, 10);
const redact = (s) => (s.length > 12 ? `${s.slice(0, 8)}…` : s);

// Hits in the committed diff against the base. Each hit has a stable id: the same text in the same file keeps it when lines move.
export function scanSecrets(root, base) {
  const mergeBase = git(root, ['merge-base', base, 'HEAD']);
  const hits = [];
  const added = git(root, ['diff', '--name-only', '--diff-filter=A', mergeBase, 'HEAD', '--', '.', ':(exclude).grounded']).split('\n').filter(Boolean);
  for (const f of added) if (ENV_FILE.test(f) && !ENV_OK.test(f)) hits.push({ id: fingerprint(f, 'env file', f), file: f, line: 0, kind: 'env file added', text: f });

  const diff = git(root, ['diff', '--unified=0', '--no-color', mergeBase, 'HEAD', '--', '.', ':(exclude).grounded'], { trim: false });
  let file = null;
  let line = 0;
  let afterMinus = false;
  for (const raw of diff.split('\n')) {
    if (afterMinus && raw.startsWith('+++ ')) {
      file = raw.slice(4).replace(/^b\//, '');
      afterMinus = false;
      continue;
    }
    afterMinus = raw.startsWith('--- ');
    if (raw.startsWith('@@')) {
      line = Number((raw.match(/\+(\d+)/) || [])[1] || 1) - 1;
      continue;
    }
    if (!file || !raw.startsWith('+')) continue;
    line++;
    const text = raw.slice(1);
    for (const p of PATTERNS) {
      const m = text.match(p.re);
      if (m) hits.push({ id: fingerprint(file, p.kind, m[0]), file, line, kind: p.kind, text: redact(m[0]) });
    }
  }
  return hits;
}

const allowedFile = (dir) => path.join(dir, 'scan', 'allowed.json');
export const readAllowed = (dir) => readJson(allowedFile(dir), []);

export function allowSecret(dir, hits, id, why) {
  if (!why) fail('--why is required: say why this is not a secret (a test fixture, a public key, a sample)');
  const hit = hits.find((h) => h.id === id);
  if (!hit) fail(`no current hit ${id}: run \`grd scan\` to list them`);
  const rows = readAllowed(dir).filter((r) => r.id !== id);
  rows.push({ id, file: hit.file, kind: hit.kind, why, ts: nowIso() });
  writeJson(allowedFile(dir), rows);
  return hit;
}

// For finish: the hits that are not marked, and the ones that are (for the PR body).
export function scanState(root, dir, base) {
  const hits = scanSecrets(root, base);
  const allowed = readAllowed(dir);
  const byId = new Map(allowed.map((a) => [a.id, a]));
  const open = hits.filter((h) => !byId.has(h.id));
  const marked = hits.filter((h) => byId.has(h.id)).map((h) => ({ ...h, why: byId.get(h.id).why }));
  return { hits, open, marked };
}

export const describeHit = (h) => `${h.id}  ${h.file}${h.line ? `:${h.line}` : ''}  ${h.kind}: ${h.text}`;
