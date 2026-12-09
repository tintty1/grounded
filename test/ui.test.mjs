// Screens: measured checks catch planted defects, stay quiet on a clean page, and the polish gate holds in finish.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GRD = path.join(HERE, '..', 'bin', 'grd.mjs');
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));

let hasPlaywright = true;
try {
  createRequire(path.join(HERE, '..', 'noop.js'))('playwright');
} catch {
  hasPlaywright = false;
}
const skip = hasPlaywright ? false : 'Playwright is not installed (grd browsers)';

const CLEAN = `<!doctype html><meta name=viewport content="width=device-width"><style>body{font:16px sans-serif;margin:24px}button{padding:12px 20px}</style><h1>Invoices</h1><p>All paid.</p><button>Export CSV</button>`;
const BROKEN = `<!doctype html><meta name=viewport content="width=device-width"><style>body{font:16px sans-serif;margin:0}.wide{width:900px;background:#eee}.box{width:60px;height:20px;overflow:hidden;white-space:nowrap}</style>
<div class=wide>wide table</div><div class=box>this label is far too long to fit</div><button style="width:14px;height:14px;padding:0"></button><img src="/missing.png" width=40 height=40><script>console.error('boom')</script>`;

const CHECKS = `<!doctype html><meta name=viewport content="width=device-width"><style>body{font:16px sans-serif;margin:24px}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}</style>
<h1>Sign in</h1><span class=sr>Skip to content</span><label><input type=checkbox> Remember me</label><input type=text placeholder=email>
<script>fetch('/api/me')</script>`;

let server;
let base;
const site = fs.mkdtempSync(path.join(os.tmpdir(), 'grd-site-'));

before(async () => {
  if (skip) return;
  fs.writeFileSync(path.join(site, 'clean.html'), CLEAN);
  fs.writeFileSync(path.join(site, 'broken.html'), BROKEN);
  fs.writeFileSync(path.join(site, 'checks.html'), CHECKS);
  const script = `const http = require('http'), fs = require('fs'), path = require('path');
const srv = http.createServer((q, s) => {
  const f = path.join(${JSON.stringify(site)}, q.url.split('?')[0]);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { s.setHeader('content-type', 'text/html'); s.end(fs.readFileSync(f)); }
  else if (q.url === '/billing') { s.statusCode = 302; s.setHeader('location', '/checks.html'); s.end(); }
  else { s.statusCode = q.url.startsWith('/api/') ? 401 : 404; s.end('no'); }
});
srv.listen(0, '127.0.0.1', () => console.log(srv.address().port));`;
  server = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise((resolve) => server.stdout.once('data', (d) => resolve(String(d).trim())));
  base = `http://127.0.0.1:${port}`;
});
after(() => server?.kill());

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grd-ui-'));
  const run = (cmd) => {
    const r = spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', env: ENV });
    if (r.status !== 0) throw new Error(`${cmd}\n${r.stdout}${r.stderr}`);
    return r.stdout;
  };
  run('git init -q -b main && git config user.email t@example.com && git config user.name t && git config commit.gpgsign false');
  return { dir, run };
}

// grd is spawned asynchronously so the fixture server in this process keeps answering.
function grd(dir, args, { ok = true } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [GRD, ...args], { cwd: dir, env: ENV });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => {
      if (ok) assert.equal(code, 0, `grd ${args.join(' ')}\n${out}`);
      else assert.notEqual(code, 0, `grd ${args.join(' ')} should fail\n${out}`);
      resolve(out);
    });
  });
}

test('shots measure planted defects and stay quiet on a clean page', { skip }, async () => {
  const { dir, run } = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  run('git add -A && git commit -qm base');
  await grd(dir, ['init', 'ui']);
  const clean = await grd(dir, ['shots', '/clean.html', '--base-url', base, '--sizes', '375x700,1280x800', '--name', 'clean']);
  assert.match(clean, /2 screens, 0 errors, 0 warnings/);
  const broken = await grd(dir, ['shots', '/broken.html', '--base-url', base, '--sizes', '375x700', '--name', 'broken'], { ok: false });
  assert.match(broken, /horizontal scroll/);
  assert.match(broken, /broken image/);
  assert.match(broken, /console error: boom/);
  assert.match(broken, /HTTP 404/);
  assert.match(broken, /clipped text/);
  assert.match(broken, /small tap target 14x14/);
  assert.ok(fs.statSync(path.join(dir, '.grounded/features/ui/shots/broken/contact-sheet.png')).size > 2000);
});

test('a PR with a UI line needs judged polish passes and clean final screens', { skip }, async () => {
  const { dir, run } = repo();
  fs.writeFileSync(path.join(dir, 'page.txt'), 'v1\n');
  run('git add -A && git commit -qm base && git checkout -qb pr1');
  await grd(dir, ['init', 'export']);
  const plan = (await grd(dir, ['plan', 'path'])).trim();
  fs.writeFileSync(plan, `# Feature: Export\n\n## Brief\nexport\n\n## In my words\nThe owner wants an export page.\n\n## Goal\nExport invoices.\n\n## Asks\n- A1: page exists\n  Proof: \`test -f page.txt\`\n  Verify: manual: open /clean.html and see the page\n\n## Riskiest unknown\nnone really. If no, nothing changes.\n\n## Must not break\nthe page, guarded by A1.\n\n## PRs\n- PR1: page\n  Asks: A1\n  Files: page.txt\n  UI: /clean.html\n\n## Out of scope\nnothing\n`);
  await grd(dir, ['config', 'set', 'redfirst.required', 'false']);
  await grd(dir, ['config', 'set', 'check.none', 'static page']);
  await grd(dir, ['config', 'set', 'polish.passes', '1']);
  await grd(dir, ['config', 'set', 'ui.baseUrl', base]);
  await grd(dir, ['config', 'set', 'ui.sizes', '375x700,1280x800']);
  const reply = path.join(os.tmpdir(), `grd-reply-${path.basename(dir)}.txt`);
  fs.writeFileSync(reply, 'NO FINDINGS\n');
  await grd(dir, ['config', 'set', 'review.command', `cat > /dev/null; cat ${reply}`]);
  await grd(dir, ['review', 'prompt', '--plan']);
  await grd(dir, ['review', 'run', '--plan']);
  await grd(dir, ['pr', 'start', 'PR1']);
  fs.writeFileSync(path.join(dir, 'page.txt'), 'v2\n');
  run('git commit -qam v2');
  await grd(dir, ['evidence', 'A1']);
  await grd(dir, ['review', 'prompt']);
  await grd(dir, ['review', 'run']);

  assert.match(await grd(dir, ['finish'], { ok: false }), /polish: 0 of 1 passes[\s\S]*no final screens/);

  // A judge's reply saved by hand needs a recorded judge, like a review round.
  fs.writeFileSync(reply, '### F1 [medium] the export button sits far from the table\nclean @ 1280\nMove it next to the heading.\n');
  const prompt = await grd(dir, ['polish', 'prompt']);
  const askFile = prompt.match(/pass 1 of 1: (\S+)/)[1];
  const ask = fs.readFileSync(askFile, 'utf8');
  assert.match(ask, /STRUCTURE/);
  assert.match(ask, /contact-sheet\.png/);
  assert.match(ask, /clean-html@1280x800\.png/);
  await grd(dir, ['polish', 'record', '--model', 'judge-model'], { ok: false });
  fs.copyFileSync(reply, path.join(path.dirname(askFile), 'findings.md'));
  assert.match(await grd(dir, ['finish'], { ok: false }), /polish pass 1: no recorded judge/);
  assert.match(await grd(dir, ['polish', 'record', '--model', 'judge-model']), /pass 1 \(model judge-model\): 1 finding/);
  assert.match(await grd(dir, ['finish'], { ok: false }), /polish pass 1: F1 is not triaged/);
  fs.writeFileSync(path.join(dir, '.grounded/features/export/polish/PR1/pass-1/triage.md'), 'F1 accept: moved the button next to the heading\n');
  fs.writeFileSync(reply, 'NO FINDINGS\n');
  await grd(dir, ['config', 'set', 'polish.command', `cat > /dev/null; cat ${reply}`]);

  // The pass limit is final: no extra pass to judge the last fix. The final screens still measure it.
  assert.match(await grd(dir, ['polish', 'prompt'], { ok: false }), /1 of 1 polish passes are done: that is the limit/);

  // --final cannot be narrowed to fewer pages or sizes.
  await grd(dir, ['shots', '--final', '/clean.html'], { ok: false });
  await grd(dir, ['shots', '--final', '--sizes', '375x700'], { ok: false });
  await grd(dir, ['shots', '--final']);
  const done = await grd(dir, ['finish']);
  assert.match(done, /polish pass 1 accepted 1 finding\(s\) at the pass limit: those fixes were not judged again/);
  assert.match(done, /- Screens: 1 polish pass\(es\) judged by a second model, then final 0 errors/);
  assert.match(done, /NOT VERIFIED YET, waiting on the owner's check: A1 \(open \/clean\.html and see the page\)/);
  assert.match(done, /Open for you \(1\):\n {2}- PR1 A1 needs your check: open \/clean\.html and see the page/);
  const evidence = fs.readFileSync(done.match(/Evidence saved: (\S+)/)[1], 'utf8');
  assert.match(evidence, /### Screens/);
  assert.match(evidence, /Errors\/warnings per pass: 0\/0 → final 0\/0/);

  // Changing the sizes after the final run makes it no longer match.
  await grd(dir, ['config', 'set', 'ui.sizes', '375x700']);
  assert.match(await grd(dir, ['finish'], { ok: false }), /final screens were taken at 375x700,1280x800, but ui.sizes is 375x700/);
  await grd(dir, ['config', 'set', 'ui.sizes', '375x700,1280x800']);

  // Swapping a screenshot after it was measured is caught.
  const shot = path.join(dir, '.grounded/features/export/polish/PR1/final/clean-html@375x700.png');
  fs.appendFileSync(shot, 'x');
  assert.match(await grd(dir, ['finish'], { ok: false }), /changed after it was measured/);
});

test('light mode skips the polish passes but still needs clean final screens', { skip }, async () => {
  const { dir, run } = repo();
  fs.writeFileSync(path.join(dir, 'page.txt'), 'v1\n');
  run('git add -A && git commit -qm base && git checkout -qb pr1');
  await grd(dir, ['init', 'export', '--light']);
  const plan = (await grd(dir, ['plan', 'path'])).trim();
  fs.writeFileSync(plan, `# Feature: Export\n\n## Brief\nexport\n\n## In my words\nThe owner wants an export page.\n\n## Goal\nExport invoices.\n\n## Asks\n- A1: page exists\n  Proof: \`test -f page.txt\`\n  Verify: manual: open /clean.html and see the page\n\n## Riskiest unknown\nnone really. If no, nothing changes.\n\n## Must not break\nthe page, guarded by A1.\n\n## PRs\n- PR1: page\n  Asks: A1\n  Files: page.txt\n  UI: /clean.html\n\n## Out of scope\nnothing\n`);
  await grd(dir, ['config', 'set', 'redfirst.required', 'false']);
  await grd(dir, ['config', 'set', 'check.none', 'static page']);
  await grd(dir, ['config', 'set', 'ui.baseUrl', base]);
  await grd(dir, ['config', 'set', 'ui.sizes', '375x700']);
  await grd(dir, ['config', 'set', 'review.command', 'cat > /dev/null; echo NO FINDINGS']);
  await grd(dir, ['pr', 'start', 'PR1']);
  fs.writeFileSync(path.join(dir, 'page.txt'), 'v2\n');
  run('git commit -qam v2');
  await grd(dir, ['evidence', 'A1']);
  await grd(dir, ['review', 'prompt']);
  await grd(dir, ['review', 'run']);
  const refused = await grd(dir, ['finish'], { ok: false });
  assert.match(refused, /polish: no final screens after the last pass: `grd shots --final`/);
  assert.doesNotMatch(refused, /passes done/);
  await grd(dir, ['shots', '--final']);
  const done = await grd(dir, ['finish']);
  assert.match(fs.readFileSync(done.match(/Evidence saved: (\S+)/)[1], 'utf8'), /No polish passes \(light mode\)\. Final screens: 0 errors/);
});

test('expected API failures warn, redirects fail, screen-reader text and labeled checkboxes pass', { skip }, async () => {
  const { dir, run } = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  run('git add -A && git commit -qm base');
  const ok = await grd(dir, ['shots', '/checks.html', '--base-url', base, '--sizes', '375x700', '--name', 'checks']);
  assert.match(ok, /1 screens, 0 errors, 1 warnings/);
  assert.match(ok, /warning checks-html@375: HTTP 401/);
  const moved = await grd(dir, ['shots', '/billing', '--base-url', base, '--sizes', '375x700', '--name', 'billing'], { ok: false });
  assert.match(moved, /redirected from \/billing to \/checks\.html/);
  const steps = path.join(dir, 'steps.json');
  fs.writeFileSync(steps, JSON.stringify([{ goto: '/checks.html' }]));
  assert.match(await grd(dir, ['shots', '--steps', steps, '--base-url', base, '--sizes', '375x700', '--name', 'noshot', '/x'], { ok: false }), /no screenshots were taken/);
});
