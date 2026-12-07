// New dependencies: names added to a manifest since the base, checked against their registry.
// Coding agents invent package names. A name no registry knows is refused by finish until the author says why it is fine.
import path from 'node:path';
import { fail, git, nowIso, readJson, writeJson } from './util.mjs';

// GRD_REGISTRY_BASE (tests only) points every registry at one local server: <base>/<registry><path>.
export const REGISTRIES = {
  npm: { host: 'https://registry.npmjs.org', path: (n) => `/${n}/latest` },
  pypi: { host: 'https://pypi.org', path: (n) => `/pypi/${n}/json` },
  go: { host: 'https://proxy.golang.org', path: (n) => `/${n.replace(/[A-Z]/g, (c) => '!' + c.toLowerCase())}/@v/list` },
  crates: { host: 'https://crates.io', path: (n) => `/api/v1/crates/${n}` },
};

const LOCAL = /^(file:|link:|workspace:|git\+|git:|github:|gitlab:|bitbucket:|https?:|\.\.?\/|\/)/;
const pyName = (spec) => {
  const s = spec.trim();
  if (!s || s.startsWith('-') || s.includes('://') || s.includes(' @ ') || /^\.?\//.test(s)) return null;
  const m = s.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)/);
  return m ? m[1].toLowerCase().replace(/[-_.]+/g, '-') : null;
};

export function parsePackageJson(text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const out = [];
  for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [name, spec] of Object.entries(json[k] || {})) if (typeof spec === 'string' && !LOCAL.test(spec)) out.push(name);
  }
  return out;
}

export function parseRequirements(text) {
  return text
    .split('\n')
    .map((l) => l.replace(/\s+#.*$/, '').replace(/^#.*$/, '').trim())
    .map(pyName)
    .filter(Boolean);
}

// The strings of every `key = [ ... ]` array in a TOML table body (brackets inside strings, like extras, do not end it).
function arrayStrings(body, keyRe) {
  const out = [];
  for (const m of body.matchAll(new RegExp(`^\\s*${keyRe}\\s*=\\s*\\[`, 'gm'))) {
    let depth = 1;
    let quote = null;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < body.length && depth > 0; i++) {
      const c = body[i];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '[') depth++;
      else if (c === ']') depth--;
    }
    out.push(...[...body.slice(start, i - 1).matchAll(/["']([^"']+)["']/g)].map((s) => s[1]));
  }
  return out;
}

// Enough TOML for the common layouts: PEP 621 arrays, PEP 735 groups, and Poetry tables.
export function parsePyproject(text) {
  const tables = splitTables(text);
  const out = [];
  for (const [name, body] of tables) {
    if (name === 'project') out.push(...arrayStrings(body, 'dependencies').map(pyName));
    else if (name === 'project.optional-dependencies' || name === 'dependency-groups') out.push(...arrayStrings(body, '[\\w.-]+').map(pyName));
    else if (/^tool\.poetry\.(dev-)?dependencies$/.test(name) || /^tool\.poetry\.group\.[\w-]+\.dependencies$/.test(name)) {
      for (const m of body.matchAll(/^\s*["']?([A-Za-z0-9._-]+)["']?\s*=\s*(.*)$/gm)) {
        if (m[1] === 'python' || /\b(path|git|url)\s*=/.test(m[2])) continue;
        out.push(pyName(m[1]));
      }
    }
  }
  return out.filter(Boolean);
}

export function parseGoMod(text) {
  const out = [];
  const replaced = new Set([...text.matchAll(/^\s*(?:replace\s+)?(\S+)(?:\s+v\S+)?\s*=>/gm)].map((m) => m[1]));
  let inRequire = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (/^require\s*\($/.test(line)) {
      inRequire = true;
      continue;
    }
    if (inRequire && line === ')') {
      inRequire = false;
      continue;
    }
    const m = line.match(inRequire ? /^(\S+)\s+v\S+/ : /^require\s+(\S+)\s+v\S+/);
    if (m && !/\/\/\s*indirect/.test(line) && !replaced.has(m[1])) out.push(m[1]);
  }
  return out;
}

export function parseCargo(text) {
  const out = [];
  for (const [name, body] of splitTables(text)) {
    const one = name.match(/^(?:workspace\.|target\.[^.]+\.)?(?:dev-|build-)?dependencies\.([^.]+)$/);
    if (one) {
      if (!/^\s*(path|git)\s*=/m.test(body)) out.push((body.match(/^\s*package\s*=\s*"([^"]+)"/m) || [])[1] || one[1].replace(/["']/g, ''));
      continue;
    }
    if (!/^(?:workspace\.|target\.[^.]+\.)?(?:dev-|build-)?dependencies$/.test(name)) continue;
    for (const m of body.matchAll(/^\s*["']?([A-Za-z0-9_-]+)["']?\s*=\s*(.*)$/gm)) {
      if (/\b(path|git)\s*=/.test(m[2])) continue;
      out.push((m[2].match(/\bpackage\s*=\s*"([^"]+)"/) || [])[1] || m[1]);
    }
  }
  return out;
}

// [table name, body text] pairs. Lines before the first header belong to the table named ''.
function splitTables(text) {
  const tables = [];
  let name = '';
  let body = [];
  for (const line of text.split('\n')) {
    const h = line.match(/^\s*\[\[?([^\]]+)\]\]?\s*(?:#.*)?$/);
    if (h) {
      tables.push([name, body.join('\n')]);
      name = h[1].trim().replace(/"/g, '').replace(/'/g, '');
      body = [];
    } else body.push(line);
  }
  tables.push([name, body.join('\n')]);
  return tables;
}

const MANIFESTS = [
  { re: /(^|\/)package\.json$/, registry: 'npm', parse: parsePackageJson },
  { re: /(^|\/)requirements[^/]*\.txt$/, registry: 'pypi', parse: parseRequirements },
  { re: /(^|\/)pyproject\.toml$/, registry: 'pypi', parse: parsePyproject },
  { re: /(^|\/)go\.mod$/, registry: 'go', parse: parseGoMod },
  { re: /(^|\/)Cargo\.toml$/, registry: 'crates', parse: parseCargo },
];
const VENDORED = /(^|\/)(node_modules|vendor|\.venv|venv|third_party)\//;

export const depKey = (d) => `${d.registry}:${d.name}`;

const manifestFor = (file) => (VENDORED.test(file) ? null : MANIFESTS.find((x) => x.re.test(file)) || null);

// Dependencies in a changed manifest at HEAD that no manifest at the merge-base had. Git only, no network.
export function newDependencies(root, base) {
  const mergeBase = git(root, ['merge-base', base, 'HEAD']);
  const old = new Set();
  for (const file of git(root, ['ls-tree', '-r', '--name-only', mergeBase]).split('\n')) {
    const m = manifestFor(file);
    if (!m) continue;
    const text = git(root, ['show', `${mergeBase}:${file}`], { allowFail: true, trim: false });
    if (text !== null) for (const name of m.parse(text)) old.add(`${m.registry}:${name}`);
  }
  const out = [];
  const seen = new Set();
  const changed = git(root, ['diff', '--name-only', mergeBase, 'HEAD', '--', '.', ':(exclude).grounded']).split('\n').filter(Boolean);
  for (const file of changed) {
    const m = manifestFor(file);
    if (!m) continue;
    const after = git(root, ['show', `HEAD:${file}`], { allowFail: true, trim: false });
    if (after === null) continue;
    for (const name of m.parse(after)) {
      const key = `${m.registry}:${name}`;
      if (old.has(key) || seen.has(key)) continue;
      seen.add(key);
      out.push({ name, registry: m.registry, manifest: file });
    }
  }
  return out.sort((a, b) => depKey(a).localeCompare(depKey(b)));
}

// Ask the registry whether the name exists. The only network call in grd; short timeout, never throws.
export async function lookup(registry, name, { timeoutMs = 8000, fetchFn = globalThis.fetch, base = process.env.GRD_REGISTRY_BASE } = {}) {
  const r = REGISTRIES[registry];
  const url = (base ? `${base.replace(/\/$/, '')}/${registry}` : r.host) + r.path(name);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { signal: ctl.signal, redirect: 'follow', headers: { 'user-agent': 'grd (grounded workflow)', accept: 'application/json' } });
    res.body?.cancel?.().catch(() => {});
    if (res.status === 200) return { status: 'found', detail: `${registry} answered 200` };
    if (res.status === 404 || res.status === 410) return { status: 'missing', detail: `${registry} answered ${res.status}` };
    return { status: 'error', detail: `${registry} answered ${res.status}` };
  } catch (e) {
    return { status: 'error', detail: ctl.signal.aborted ? `no answer from ${registry} in ${timeoutMs} ms` : `${registry}: ${e.cause?.code || e.message}` };
  } finally {
    clearTimeout(timer);
  }
}

const depsFile = (dir, pr) => path.join(dir, 'deps', `${pr}.json`);
const acksFile = (dir) => path.join(dir, 'deps', 'acks.json');
export const readDeps = (dir, pr) => readJson(depsFile(dir, pr), null);
export const readAcks = (dir) => readJson(acksFile(dir), []);

export async function verifyDeps(root, dir, pr, base, { timeoutMs } = {}) {
  const deps = newDependencies(root, base);
  const checked = [];
  for (const d of deps) checked.push({ ...d, ...(await lookup(d.registry, d.name, { timeoutMs })) });
  const rec = { pr, sha: git(root, ['rev-parse', 'HEAD']), ts: nowIso(), deps: checked };
  writeJson(depsFile(dir, pr), rec);
  return rec;
}

export function ackDep(dir, key, why) {
  if (!why) fail('--why is required: where the package comes from and how you know it is real (a private registry, a vendored copy, a check you ran)');
  if (!/^(npm|pypi|go|crates):\S+$/.test(key)) fail('give the dependency as <registry>:<name>, like npm:left-pad (see `grd deps`)');
  const rows = readAcks(dir).filter((r) => r.key !== key);
  rows.push({ key, why, ts: nowIso() });
  writeJson(acksFile(dir), rows);
}

// For finish: every new dependency must be found on its registry, or acknowledged with a reason.
export function depsState(root, dir, pr, base) {
  const current = newDependencies(root, base);
  const rec = readDeps(dir, pr);
  const acks = new Map(readAcks(dir).map((a) => [a.key, a]));
  const problems = [];
  const deps = current.map((d) => {
    const key = depKey(d);
    const v = rec?.deps.find((x) => depKey(x) === key);
    const ack = acks.get(key);
    const row = { ...d, key, status: v?.status || 'unchecked', detail: v?.detail || '', ack: ack?.why || null };
    if (row.status === 'found') return row;
    if (ack) return row;
    if (!v) problems.push(`${key} (${d.manifest}) is new and not verified: \`grd deps\``);
    else if (v.status === 'missing') problems.push(`${key} is not on ${d.registry} (${v.detail}): check the name. A private or vendored package: \`grd deps ack ${key} --why "<where it comes from>"\``);
    else problems.push(`${key} could not be verified (${v.detail}): \`grd deps\` again when online, or \`grd deps ack ${key} --why "<how you know it is real>"\``);
    return row;
  });
  return { deps, problems };
}
