// The gates added after the design review: fast checks, pinned plan review, reviewer provenance, light mode,
// the secret scan, new dependencies (against a local stub registry, never the network) and red-first coverage.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { lookup, parseCargo, parseGoMod, parsePackageJson, parsePyproject, parseRequirements } from '../lib/deps.mjs';
import { expectProblem } from '../lib/evidence.mjs';
import { planHash, sameModelWarning } from '../lib/review.mjs';

const GRD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'grd.mjs');
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));

// A stand-in for npm, PyPI, the Go proxy and crates.io, in its own process so sync grd calls can reach it.
// Any path with "made-up" is 404, "slow" never answers, "flaky" is 500, the rest is 200.
let registry;
let registryBase;
before(async () => {
  const script = `const http = require('http');
const srv = http.createServer((q, s) => {
  if (q.url.includes('slow')) return;
  s.statusCode = q.url.includes('made-up') ? 404 : q.url.includes('flaky') ? 500 : 200;
  s.end('{}');
});
srv.listen(0, '127.0.0.1', () => console.log(srv.address().port));`;
  registry = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise((resolve) => registry.stdout.once('data', (d) => resolve(String(d).trim())));
  registryBase = `http://127.0.0.1:${port}`;
});
after(() => registry?.kill());

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grd-gate-'));
  const run = (cmd) => {
    const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', env: ENV });
    if (r.status !== 0) throw new Error(`${cmd}\n${r.stdout}${r.stderr}`);
    return r.stdout;
  };
  run('git init -q -b main && git config user.email t@example.com && git config user.name t && git config commit.gpgsign false');
  return { dir, run, write: (f, s) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), s)) };
}

function grd(dir, args, { ok = true, env = {} } = {}) {
  const r = spawnSync(process.execPath, [GRD, ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, GRD_REGISTRY_BASE: registryBase, ...env } });
  const out = r.stdout + r.stderr;
  if (ok) assert.equal(r.status, 0, `grd ${args.join(' ')}\n${out}`);
  else assert.notEqual(r.status, 0, `grd ${args.join(' ')} should fail\n${out}`);
  return out;
}

// finish prints the PR body; the tables are in the evidence file it names.
const finished = (dir) => {
  const out = grd(dir, ['finish']);
  return { body: out.split('\n\nPR body saved:')[0], evidence: fs.readFileSync(out.match(/Evidence saved: (\S+)/)[1], 'utf8') };
};

const PLAN = `# Feature: Split a bill

## Brief
let people split a bill

## In my words
The owner wants this, restated in my own words.

## Goal
Split a bill between people so that no cent is lost.

## Asks
- A1: the file exists
  Proof: \`test -f src/split.mjs\`

## Riskiest unknown
Whether callers expect integer cents. If not, the API changes.

## Must not break
The shares always add up to the total, guarded by A1.

## PRs
- PR1: split function
  Asks: A1
  Files: src/, test/, package.json, requirements.txt, go.mod, Cargo.toml, pyproject.toml, .env
  API: adds export split(total, n)

## Out of scope
Currencies.
`;

// A light-mode repo with one committed change, the proof done, a clean review round recorded, no red-first needed.
function readyRepo({ reviewed = true } = {}) {
  const r = repo();
  r.write('src/split.mjs', 'x\n');
  r.run('git add -A && git commit -qm base');
  grd(r.dir, ['init', 'split-bill', '--light']);
  fs.writeFileSync(grd(r.dir, ['plan', 'path']).trim(), PLAN);
  grd(r.dir, ['config', 'set', 'redfirst.required', 'false']);
  r.run('git checkout -qb work');
  grd(r.dir, ['pr', 'start', 'PR1']);
  r.write('src/split.mjs', 'y\n');
  r.run('git commit -qam work');
  grd(r.dir, ['evidence', 'A1']);
  if (reviewed) {
    grd(r.dir, ['config', 'set', 'review.command', 'cat > /dev/null; echo NO FINDINGS']);
    grd(r.dir, ['review', 'prompt']);
    grd(r.dir, ['review', 'run']);
  }
  return r;
}

test('check gate: configured commands must pass at HEAD on a clean tree, and a repo can opt out with a reason', () => {
  const { dir, run, write } = readyRepo();
  assert.match(grd(dir, ['check'], { ok: false }), /no check command is configured: set the repo's fast checks: `grd config set check\.unit/);
  assert.match(grd(dir, ['finish'], { ok: false }), /check: no check command is configured/);

  grd(dir, ['config', 'set', 'check.unit', 'test -f src/split.mjs']);
  grd(dir, ['config', 'set', 'check.lint', 'test -f src/nope.mjs']);
  assert.match(grd(dir, ['finish'], { ok: false }), /check: no run: `grd check`/);
  assert.match(grd(dir, ['check'], { ok: false }), /lint: `test -f src\/nope\.mjs` exit 1[\s\S]*checks FAILED/);
  assert.match(grd(dir, ['finish'], { ok: false }), /check: lint failed \(exit 1\), see check\/PR1-lint\.log: fix it, commit, then `grd check` again/);

  grd(dir, ['config', 'set', 'check.lint', 'test -f src/split.mjs']);
  assert.match(grd(dir, ['finish'], { ok: false }), /check: lint failed/);
  write('src/split.mjs', 'z\n');
  assert.match(grd(dir, ['check']), /uncommitted/);
  assert.match(grd(dir, ['finish'], { ok: false }), /check: it ran on uncommitted code/);
  run('git commit -qam z');
  grd(dir, ['check']);
  grd(dir, ['config', 'set', 'check.typecheck', 'echo tc']);
  assert.match(grd(dir, ['finish'], { ok: false }), /check: the check commands changed since it ran/);
  grd(dir, ['config', 'set', 'check.typecheck', 'test -d src']);
  grd(dir, ['check']);
  grd(dir, ['evidence', 'A1']);
  grd(dir, ['review', 'prompt']);
  grd(dir, ['review', 'run']);
  const { body, evidence } = finished(dir);
  assert.match(evidence, /\| unit \| `test -f src\/split\.mjs` \| pass at [0-9a-f]{8} \|\n\| lint \|[^\n]*\n\| typecheck \| `test -d src` \| pass/);
  assert.match(body, /- Checks: unit pass, lint pass \(credited from unit's run\), typecheck pass at [0-9a-f]{8}/);
  assert.match(body, /Contract changes declared in the plan: adds export split\(total, n\)/);

  // A later commit makes it stale.
  write('src/split.mjs', 'w\n');
  run('git commit -qam w');
  assert.match(grd(dir, ['finish'], { ok: false }), /check: stale \(code changed since/);
});

test('reviewer provenance: record needs findings.md, refuses twice, and refuses the builder model unless allowed', () => {
  const { dir } = readyRepo({ reviewed: false });
  grd(dir, ['config', 'set', 'check.none', 'toy']);
  const round = grd(dir, ['review', 'prompt']).match(/round 1: (\S+)/)[1];
  assert.match(fs.readFileSync(round, 'utf8'), /The plan's API line for PR1: adds export split\(total, n\)/);
  assert.match(grd(dir, ['review', 'record', '--model', 'other'], { ok: false }), /round 1 has no findings\.md yet/);
  grd(dir, ['review', 'record'], { ok: false });
  // A reviewer command that runs the builder's model is refused before it runs.
  grd(dir, ['config', 'set', 'builder.model', 'claude-opus-4-5']);
  grd(dir, ['config', 'set', 'review.command', 'claude -p --model claude-opus-4-5']);
  assert.match(grd(dir, ['review', 'run'], { ok: false }), /every reviewer \(command `claude -p --model claude-opus-4-5`\) looks like the builder model/);
  assert.equal(fs.existsSync(path.join(path.dirname(round), 'findings.md')), false);
  fs.writeFileSync(path.join(path.dirname(round), 'findings.md'), 'NO FINDINGS\n');
  assert.match(grd(dir, ['finish'], { ok: false }), /review round 1: no recorded reviewer: `grd review run` with review\.command set, or after a subagent reviewed: `grd review record --model <its model id>`/);
  assert.match(grd(dir, ['review', 'record', '--model', 'claude-opus-4-5', '--builder', 'claude-opus-4-5'], { ok: false }), /every reviewer \(model claude-opus-4-5\) looks like the builder model[\s\S]*review\.sameModelOk/);
  // With no other model available, the owner can allow it, and the PR body says so.
  grd(dir, ['config', 'set', 'review.sameModelOk', 'only one model on this machine']);
  assert.match(grd(dir, ['review', 'record', '--model', 'claude-opus-4-5']), /round 1 \(model claude-opus-4-5\): NO FINDINGS\nwarning: every reviewer/);
  assert.match(grd(dir, ['review', 'record', '--model', 'x'], { ok: false }), /already has a recorded reviewer/);
  const { body, evidence } = finished(dir);
  assert.match(body, /Reviewed by the builder's own model: only one model on this machine\./);
  assert.match(evidence, /Reviewed by: round 1 \(full\) model claude-opus-4-5\./);
  assert.doesNotMatch(body, /Plan pre-mortem/);
  assert.equal(sameModelWarning({ kind: 'model', model: 'gpt-5' }, 'claude-opus-4-5'), null);
  assert.match(sameModelWarning({ kind: 'command', command: 'claude -p --model claude-opus-4-5' }, 'claude-opus-4-5'), /not independent/);
  assert.equal(sameModelWarning({ kind: 'command', command: 'codex exec -' }, ''), null);
});

test('light mode: no plan review, one review round, and the PR body says so', () => {
  const { dir, write, run } = repo();
  write('src/split.mjs', 'x\n');
  run('git add -A && git commit -qm base');
  assert.match(grd(dir, ['init', 'split-bill', '--light']), /light mode: no plan pre-mortem, no polish passes, one review round/);
  fs.writeFileSync(grd(dir, ['plan', 'path']).trim(), PLAN);
  grd(dir, ['config', 'set', 'redfirst.required', 'false']);
  grd(dir, ['config', 'set', 'check.none', 'toy']);
  assert.match(grd(dir, ['status']), /\(light mode\)[\s\S]*next: `grd pr start PR1`/);
  run('git checkout -qb work');
  assert.match(grd(dir, ['pr', 'start', 'PR1']), /api adds export split\(total, n\)\nlight mode/);
  write('src/split.mjs', 'y\n');
  run('git commit -qam work');
  grd(dir, ['evidence', 'A1']);
  const reply = path.join(os.tmpdir(), `grd-light-${path.basename(dir)}.txt`);
  fs.writeFileSync(reply, '### F1 [low] y should be z\nsrc/split.mjs:1\nUse z.\n');
  grd(dir, ['config', 'set', 'review.command', `cat > /dev/null; cat ${reply}`]);
  const ask = grd(dir, ['review', 'prompt']).match(/round 1: (\S+)/)[1];
  grd(dir, ['review', 'run']);
  fs.writeFileSync(path.join(path.dirname(ask), 'triage.md'), 'F1 reject: y is the spec evidence: plan A1\n');
  // One round is the limit in light mode: a triaged round with no accepted finding is done.
  assert.match(grd(dir, ['review', 'status']), /review done/);
  assert.match(grd(dir, ['finish']), /\*\*Light mode: no plan pre-mortem and no polish passes/);
  // Switching an existing feature to light is explicit.
  grd(dir, ['init', 'other']);
  assert.match(grd(dir, ['init', 'split-bill']), /switched to split-bill \(light mode/);
});

test('secret scan: a key or a .env file in the diff blocks finish until it is removed or marked with a reason', () => {
  const { dir, write, run } = readyRepo();
  grd(dir, ['config', 'set', 'check.none', 'toy']);
  assert.match(grd(dir, ['scan']), /secret scan: no hits/);
  const key = 'AKIA' + 'IOSFODNN7EXAMPLE';
  write('src/aws.mjs', `export const id = "${key}";\n`);
  write('.env', 'DB_PASSWORD=hunter2hunter2hunter2\n');
  write('.env.example', 'DB_PASSWORD=\n');
  write('src/ok.mjs', 'const token = "${TOKEN}"; const password = "<your password here>";\n');
  run('git add -A && git commit -qm "oops"');
  const scan = grd(dir, ['scan'], { ok: false });
  assert.match(scan, /HIT\s+[0-9a-f]{10}\s+src\/aws\.mjs:1\s+AWS access key: AKIAIOSF…/);
  assert.match(scan, /HIT\s+[0-9a-f]{10}\s+\.env\s+env file added/);
  assert.doesNotMatch(scan, /\.env\.example|src\/ok\.mjs/);
  const finish = grd(dir, ['finish'], { ok: false });
  assert.match(finish, /secret in the diff: src\/aws\.mjs:1 AWS access key \(AKIAIOSF…\)\. Remove it and rewrite the commit, or if it is not a secret: `grd scan allow [0-9a-f]{10} --why/);
  assert.match(finish, /secret in the diff: \.env env file added/);
  const idFor = (file) => scan.match(new RegExp(`HIT\\s+([0-9a-f]{10})\\s+${file.replace(/\./g, '\\.')}\\s`))[1];
  grd(dir, ['scan', 'allow', idFor('src/aws.mjs:1')], { ok: false });
  grd(dir, ['scan', 'allow', 'nope', '--why', 'x'], { ok: false });
  grd(dir, ['scan', 'allow', idFor('src/aws.mjs:1'), '--why', 'the documented AWS example key']);
  grd(dir, ['scan', 'allow', idFor('.env'), '--why', 'local dev defaults, no real credentials']);
  assert.match(grd(dir, ['scan']), /allowed\s+[0-9a-f]{10}\s+src\/aws\.mjs:1[^\n]*\(the documented AWS example key\)/);
  grd(dir, ['evidence', 'A1']);
  grd(dir, ['review', 'prompt']);
  grd(dir, ['review', 'run']);
  const { body, evidence } = finished(dir);
  assert.match(body, /- Secret scan: 2 hit\(s\), each marked as not a secret/);
  assert.match(evidence, /Secret scan of the diff: 2 hit\(s\), all marked as not secrets by the author\.\n- `\.env` env file added: local dev defaults[^\n]*\n- `src\/aws\.mjs` AWS access key: the documented AWS example key/);
  // The mark follows the text, not the line: moving the line keeps it, changing the key does not.
  write('src/aws.mjs', `// moved\nexport const id = "${key}";\n`);
  run('git commit -qam move');
  assert.doesNotMatch(grd(dir, ['finish'], { ok: false }), /secret in the diff/);
  write('src/aws.mjs', 'export const id = "AKIA' + 'IOSFODNN7EXAMPLF";\n');
  run('git commit -qam change');
  assert.match(grd(dir, ['finish'], { ok: false }), /secret in the diff: src\/aws\.mjs:1 AWS access key/);
});

test('new dependencies: each one is looked up on its registry; missing or unverified ones block finish until acknowledged', () => {
  const { dir, write, run } = readyRepo();
  grd(dir, ['config', 'set', 'check.none', 'toy']);
  grd(dir, ['config', 'set', 'deps.timeoutMs', '500']);
  assert.match(grd(dir, ['deps']), /no new dependencies since main/);
  // Manifests on the base: only new names count, not ones already there.
  run('git checkout -q main');
  write('package.json', JSON.stringify({ name: 'x', dependencies: { 'already-there': '^1' } }));
  write('requirements.txt', 'Django>=4\n');
  run('git add -A && git commit -qm manifests && git checkout -q work && git merge -q --no-edit main');
  write('package.json', JSON.stringify({ name: 'x', dependencies: { 'already-there': '^1', 'left-pad': '^1', '@scope/made-up-pkg': '1', local: 'file:../local' }, devDependencies: { 'slow-pkg': '1' } }));
  write('requirements.txt', 'django>=4\nrequests==2.31  # http\n-e .\nflaky-lib\n');
  write('go.mod', 'module x\n\ngo 1.22\n\nrequire (\n\tgithub.com/Real/Thing v1.2.3\n\tgolang.org/x/indirect v0.1.0 // indirect\n)\n');
  write('Cargo.toml', '[package]\nname = "x"\n\n[dependencies]\nserde = { version = "1", features = ["derive"] }\nlocal = { path = "../local" }\n\n[dev-dependencies]\nmade-up-crate = "0.1"\n');
  write('pyproject.toml', '[project]\nname = "x"\ndependencies = [\n  "httpx>=0.27",\n  "django",\n]\n\n[tool.poetry.dependencies]\npython = "^3.12"\nrich = "^13"\n');
  run('git add -A && git commit -qm deps');

  assert.match(grd(dir, ['finish'], { ok: false }), /deps: npm:left-pad \(package\.json\) is new and not verified: `grd deps`/);
  const out = grd(dir, ['deps'], { ok: false });
  assert.match(out, /found\s+npm:left-pad \(package\.json\): npm answered 200/);
  assert.match(out, /MISSING\s+npm:@scope\/made-up-pkg/);
  assert.match(out, /UNCHECKED\s+npm:slow-pkg[^\n]*no answer from npm in 500 ms/);
  assert.match(out, /found\s+pypi:requests \(requirements\.txt\)/);
  assert.match(out, /UNCHECKED\s+pypi:flaky-lib[^\n]*pypi answered 500/);
  assert.match(out, /found\s+pypi:httpx \(pyproject\.toml\)/);
  assert.match(out, /found\s+pypi:rich/);
  assert.match(out, /found\s+go:github\.com\/Real\/Thing/);
  assert.match(out, /found\s+crates:serde/);
  assert.match(out, /MISSING\s+crates:made-up-crate/);
  assert.doesNotMatch(out, /already-there|npm:local|crates:local|indirect|pypi:django/);
  assert.match(out, /npm:@scope\/made-up-pkg is not on npm \(npm answered 404\): check the name\. A private or vendored package: `grd deps ack npm:@scope\/made-up-pkg --why/);
  assert.match(out, /npm:slow-pkg could not be verified \(no answer from npm in 500 ms\): `grd deps` again when online, or `grd deps ack npm:slow-pkg --why/);
  assert.match(grd(dir, ['status']), /new dependencies: 10, 4 not verified/);

  grd(dir, ['deps', 'ack', 'npm:slow-pkg'], { ok: false });
  grd(dir, ['deps', 'ack', 'slow-pkg', '--why', 'x'], { ok: false });
  grd(dir, ['deps', 'ack', 'npm:slow-pkg', '--why', 'npm was down; it is the usual slow-pkg from the monorepo']);
  grd(dir, ['deps', 'ack', 'npm:@scope/made-up-pkg', '--why', 'private package in our registry']);
  grd(dir, ['deps', 'ack', 'pypi:flaky-lib', '--why', 'pypi 500 at the time; pip install worked']);
  grd(dir, ['deps', 'ack', 'crates:made-up-crate', '--why', 'vendored under crates/']);
  grd(dir, ['evidence', 'A1']);
  grd(dir, ['review', 'prompt']);
  grd(dir, ['review', 'run']);
  const { body, evidence } = finished(dir);
  assert.match(body, /- New dependencies: 10, not verified on their registry: crates:made-up-crate, npm:@scope\/made-up-pkg, npm:slow-pkg and 1 more/);
  assert.match(evidence, /### New dependencies\n\n\| Dependency \| Manifest \| Registry check \|/);
  assert.match(evidence, /\| npm:left-pad \| `package\.json` \| found \(npm answered 200\) \|/);
  assert.match(evidence, /\| npm:@scope\/made-up-pkg \| `package\.json` \| NOT VERIFIED \(npm answered 404\); author says: private package in our registry \|/);
  assert.match(evidence, /\| npm:slow-pkg \| `package\.json` \| NOT VERIFIED \(no answer from npm in 500 ms\); author says: npm was down/);
});

test('manifest parsers and the registry lookup', async () => {
  assert.deepEqual(parsePackageJson('{"dependencies":{"a":"1","b":"github:x/y"},"peerDependencies":{"c":"*"}}'), ['a', 'c']);
  assert.deepEqual(parsePackageJson('not json'), []);
  assert.deepEqual(parseRequirements('# c\nFoo_Bar[extra]>=1 ; python_version>"3"\n--index-url x\nhttps://x/y.whl\npkg @ https://x\n'), ['foo-bar']);
  assert.deepEqual(parsePyproject('[project]\ndependencies = ["a>=1", "B[x]"]\n[project.optional-dependencies]\ndev = ["c"]\n[dependency-groups]\ntest = ["d"]\n[tool.poetry.group.dev.dependencies]\ne = "1"\nf = { path = "../f" }\n'), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(parseGoMod('module m\nrequire a.b/c v1.0.0\nrequire (\n\td.e/f v2.0.0\n\tg.h/i v1.0.0 // indirect\n\tj.k/l v1.0.0\n)\nreplace j.k/l => ../l\n'), ['a.b/c', 'd.e/f']);
  assert.deepEqual(parseCargo('[dependencies]\na = "1"\nb = { package = "real-b", version = "1" }\nc = { git = "x" }\n[dependencies.d]\nversion = "1"\n[target."cfg(unix)".dependencies]\ne = "1"\n'), ['a', 'real-b', 'd', 'e']);
  const calls = [];
  const fetchFn = async (url) => (calls.push(url), { status: url.includes('nope') ? 404 : 200 });
  assert.deepEqual(await lookup('npm', '@s/p', { fetchFn, base: '' }), { status: 'found', detail: 'npm answered 200' });
  assert.equal(calls[0], 'https://registry.npmjs.org/@s/p/latest');
  assert.deepEqual(await lookup('go', 'github.com/Foo/Bar', { fetchFn, base: '' }), { status: 'found', detail: 'go answered 200' });
  assert.equal(calls[1], 'https://proxy.golang.org/github.com/!foo/!bar/@v/list');
  assert.equal((await lookup('pypi', 'nope', { fetchFn, base: '' })).status, 'missing');
  assert.equal(calls[2], 'https://pypi.org/pypi/nope/json');
  const down = await lookup('crates', 'x', { fetchFn: async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }); }, base: '' });
  assert.deepEqual(down, { status: 'error', detail: 'crates: ENOTFOUND' });
});

test('red-first: generic --expect values are refused, and tests added after the run are noticed', () => {
  for (const bad of ['Error', 'fail', 'assert', 'not ok']) assert.match(expectProblem(bad), /too generic/);
  for (const blank of ['', ' ']) assert.match(expectProblem(blank), /required/);
  for (const good of ['LOST_CENTS', 'E4012', 'abc']) assert.equal(expectProblem(good), null);
  const { dir, write, run } = repo();
  write('src/a.mjs', 'export const f = () => 1;\n');
  run('git add -A && git commit -qm base');
  grd(dir, ['init', 'split-bill', '--light']);
  fs.writeFileSync(grd(dir, ['plan', 'path']).trim(), PLAN.replace('test -f src/split.mjs', 'node --test'));
  grd(dir, ['config', 'set', 'check.none', 'toy']);
  run('git checkout -qb work');
  grd(dir, ['pr', 'start', 'PR1']);
  write('test/a.test.mjs', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { f } from '../src/a.mjs';\ntest('two', () => assert.equal(f(), 2, 'WANT_TWO'));\n");
  write('src/a.mjs', 'export const f = () => 2;\n');
  run('git add -A && git commit -qm "f returns 2"');
  grd(dir, ['redfirst', '--expect', 'WANT_TWO', '--', 'node', '--test']);
  grd(dir, ['evidence', 'A1']);
  grd(dir, ['config', 'set', 'review.command', 'cat > /dev/null; echo NO FINDINGS']);
  grd(dir, ['review', 'prompt']);
  grd(dir, ['review', 'run']);
  grd(dir, ['finish']);
  // A second test file, added after the red-first run, was never shown red.
  write('test/b.test.mjs', "import { test } from 'node:test';\ntest('always', () => {});\n");
  run('git add -A && git commit -qm "more tests"');
  grd(dir, ['evidence', 'A1']);
  grd(dir, ['review', 'prompt']);
  grd(dir, ['review', 'run']);
  assert.match(grd(dir, ['finish'], { ok: false }), /red-first: these test files changed since the last run and were never shown red: test\/b\.test\.mjs\. Run `grd redfirst` again/);
});

test('red-first skip: a PR with no new test skips it with a reason; a test file added later voids the skip', () => {
  const { dir, run, write } = readyRepo();
  grd(dir, ['config', 'set', 'redfirst.required', 'true']);
  grd(dir, ['config', 'set', 'check.none', 'toy']);
  assert.match(grd(dir, ['finish'], { ok: false }), /red-first: no run[^\n]*`grd redfirst skip --why "\.\.\."`/);
  assert.match(grd(dir, ['redfirst', 'skip'], { ok: false }), /--why is required/);
  assert.match(grd(dir, ['redfirst', 'skip', '--why', 'a rename the existing tests cover']), /red-first skipped for PR1/);
  const { body, evidence } = finished(dir);
  assert.match(body, /- Red first: skipped, no new test \(a rename the existing tests cover\)/);
  assert.match(evidence, /### Red first\n\nSkipped: the PR adds no test\. Reason: a rename the existing tests cover/);

  write('test/split.test.mjs', 'test\n');
  run('git add -A && git commit -qm "a test"');
  assert.match(grd(dir, ['finish'], { ok: false }), /red-first was skipped \(a rename the existing tests cover\), but the PR adds test files: test\/split\.test\.mjs/);
  assert.match(grd(dir, ['redfirst', 'skip', '--why', 'again'], { ok: false }), /this PR adds test files \(test\/split\.test\.mjs\)/);
});

test('plan hash ignores comments and blank lines, not words', () => {
  const a = planHash('# Feature: x\n\n- A1: y  \n<!-- c -->\n');
  assert.equal(a, planHash('# Feature: x\n- A1: y\n<!-- other -->\n\n\n'));
  assert.notEqual(a, planHash('# Feature: x\n- A1: z\n'));
});
