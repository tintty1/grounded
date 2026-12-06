// Screens: screenshots at several sizes with measured checks, and a contact sheet. Playwright loads only when this runs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail, git, isDirty, nowIso, readJson, sh, writeJson } from './util.mjs';

export const GD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PLAYWRIGHT_PIN = '1.65.2';

export const DEFAULT_SIZES = [
  { name: 'phone', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'laptop', width: 1280, height: 800 },
  { name: 'desktop', width: 1920, height: 1080 },
];

export function loadPlaywright(root) {
  for (const base of [root, GD_ROOT]) {
    for (const name of ['playwright', '@playwright/test']) {
      try {
        const pw = createRequire(path.join(base, 'noop.js'))(name);
        if (pw?.chromium) return pw;
      } catch {
        // try the next one
      }
    }
  }
  fail('Playwright is not installed: run `grd browsers` once (it installs into the grounded folder), or add playwright to your project');
}

export function installBrowsers() {
  const steps = [
    `npm install --no-save --no-package-lock --no-audit --no-fund playwright@${PLAYWRIGHT_PIN}`,
    `"${path.join(GD_ROOT, 'node_modules', '.bin', 'playwright')}" install chromium`,
  ];
  for (const cmd of steps) {
    process.stdout.write(`$ ${cmd}\n`);
    const r = sh(cmd, { cwd: GD_ROOT });
    process.stdout.write(r.out.split('\n').slice(-8).join('\n') + '\n');
    if (r.code !== 0) fail(`failed: ${cmd}`);
  }
}

// Runs in the page. Returns measured problems: errors break the screen, warnings weaken it.
function pageChecks() {
  const W = window.innerWidth;
  const errors = [];
  const warnings = [];
  const name = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) return `${s}#${el.id}`;
    if (typeof el.className === 'string' && el.className.trim()) s += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
    const text = (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 30);
    return text ? `${s} "${text}"` : s;
  };
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0;
  };
  const all = [...document.body.querySelectorAll('*')];

  if (document.documentElement.scrollWidth > W + 1) {
    const wide = all.filter((el) => shown(el) && el.getBoundingClientRect().right > W + 1 && !(el.parentElement && el.parentElement.getBoundingClientRect().right > W + 1 && el.parentElement !== document.body));
    errors.push(`horizontal scroll: page is ${document.documentElement.scrollWidth}px wide at ${W}px${wide.length ? `, caused by ${wide.slice(0, 3).map(name).join(', ')}` : ''}`);
  }

  // Visually hidden on purpose (screen-reader text): tiny boxes, or clipped away.
  const srOnly = (el, cs) => {
    const r = el.getBoundingClientRect();
    return r.width <= 2 || r.height <= 2 || (cs.clip && cs.clip !== 'auto') || (cs.clipPath && cs.clipPath !== 'none');
  };
  let clipped = 0;
  for (const el of all) {
    if (clipped >= 8) break;
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!hasText || !shown(el)) continue;
    const cs = getComputedStyle(el);
    if (srOnly(el, cs) || cs.display === 'inline') continue;
    const over = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
    if (!over) continue;
    const hides = /hidden|clip/.test(cs.overflowX + cs.overflowY);
    if (hides && (cs.textOverflow === 'ellipsis' || (cs.webkitLineClamp && cs.webkitLineClamp !== 'none'))) continue;
    if (/auto|scroll/.test(cs.overflowX + cs.overflowY)) continue;
    warnings.push(`${hides ? 'clipped text' : 'text overflows its box'}: ${name(el)}`);
    clipped++;
  }

  // Small in both directions (a 158x21 text field is easy to hit). A checkbox or radio inside or tied to a label is hit through the label.
  let tiny = 0;
  for (const el of document.querySelectorAll('a, button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=tab], [onclick]')) {
    if (tiny >= 8) break;
    if (!shown(el) || getComputedStyle(el).display === 'inline') continue;
    if (el.matches('input[type=checkbox], input[type=radio]') && (el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)))) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 24 && r.height < 24) {
      warnings.push(`small tap target ${Math.round(r.width)}x${Math.round(r.height)}: ${name(el)}`);
      tiny++;
    }
  }

  for (const img of document.querySelectorAll('img')) {
    if (img.complete && img.naturalWidth === 0 && shown(img)) errors.push(`broken image: ${img.getAttribute('src')}`);
  }

  if (!document.body.innerText.trim() && !document.querySelector('canvas, svg, img, video')) errors.push('blank page');
  return { errors, warnings };
}

const slug = (s) => s.replace(/^https?:\/\/[^/]+/, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'home';

export function parseSizes(spec) {
  if (!spec) return DEFAULT_SIZES;
  if (Array.isArray(spec)) return spec;
  return spec.split(',').map((s) => {
    const m = s.trim().match(/^(\d+)x(\d+)$/);
    if (!m) fail(`size ${s} is not WIDTHxHEIGHT`);
    return { name: s.trim(), width: Number(m[1]), height: Number(m[2]) };
  });
}

// Each target is { url } or a steps list: [{goto}, {click}, {fill: [sel, text]}, {press}, {wait: sel|ms}, {shot: name}].
export async function runShots(root, outDir, { baseUrl, paths, steps, sizes, storageState, label, targets }) {
  const pw = loadPlaywright(root);
  const resolve = (p) => (/^https?:/.test(p) ? p : new URL(p, baseUrl).href);
  if (!steps && !paths?.length) fail('give pages to shoot: paths (like /billing) or --steps <file.json>');
  if (!baseUrl && (steps || paths).some((p) => typeof p === 'string' && !/^https?:/.test(p))) fail('no base URL: pass --base-url or set ui.baseUrl');
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of fs.readdirSync(outDir)) if (f.endsWith('.png')) fs.rmSync(path.join(outDir, f));

  const browser = await pw.chromium.launch({ args: ['--mute-audio'] });
  const pages = [];
  try {
    for (const size of sizes) {
      const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, storageState: storageState || undefined, deviceScaleFactor: 1 });
      const page = await context.newPage();
      let runtime = [];
      let soft = [];
      // A failed page load is an error. A failed API call or asset is a warning: a 401 from /api/me on a login page can be expected.
      // Chromium also logs each failed response as a console error; that line is dropped, the response itself is counted.
      page.on('console', (m) => m.type() === 'error' && !/^Failed to load resource/.test(m.text()) && runtime.push(`console error: ${m.text().slice(0, 200)}`));
      page.on('pageerror', (e) => runtime.push(`uncaught: ${String(e.message || e).slice(0, 200)}`));
      page.on('response', (r) => {
        if (r.status() < 400 || /favicon/.test(r.url())) return;
        const line = `HTTP ${r.status()}: ${r.url().slice(0, 160)}`;
        if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) runtime.push(line);
        else soft.push(line);
      });
      const seen = new Set();
      const shoot = async (name, requested) => {
        if (seen.has(name)) fail(`two screenshots are named "${name}": give each shot step or path a distinct name`);
        seen.add(name);
        await page.waitForTimeout(300);
        if (requested) {
          const want = new URL(resolve(requested)).pathname.replace(/\/$/, '') || '/';
          const got = new URL(page.url()).pathname.replace(/\/$/, '') || '/';
          if (want !== got) runtime.push(`redirected from ${want} to ${got} (logged out? set ui.storageState)`);
        }
        const file = path.join(outDir, `${name}@${size.width}x${size.height}.png`);
        await page.screenshot({ path: file, fullPage: true, animations: 'disabled' });
        const found = await page.evaluate(pageChecks);
        const buf = fs.readFileSync(file);
        pages.push({ name, size: size.name, width: size.width, height: size.height, url: page.url(), file: path.basename(file), bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), errors: [...runtime, ...found.errors], warnings: [...soft, ...found.warnings] });
        runtime = [];
        soft = [];
      };
      const go = async (url) => {
        const res = await page.goto(resolve(url), { waitUntil: 'load', timeout: 30000 }).catch((e) => fail(`could not open ${resolve(url)}: ${e.message.split('\n')[0]}. Is the dev server running?`));
        await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        return res;
      };
      if (steps) {
        for (const s of steps) {
          if (s.goto) await go(s.goto);
          else if (s.click) await page.click(s.click, { timeout: 10000 });
          else if (s.fill) await page.fill(s.fill[0], s.fill[1], { timeout: 10000 });
          else if (s.press) await page.keyboard.press(s.press);
          else if (s.wait !== undefined) await (typeof s.wait === 'number' ? page.waitForTimeout(s.wait) : page.waitForSelector(s.wait, { timeout: 10000 }));
          else if (s.shot) await shoot(slug(s.shot));
          else fail(`unknown step ${JSON.stringify(s)}`);
        }
      } else {
        for (const p of paths) {
          await go(p);
          await shoot(slug(p), p);
        }
      }
      await context.close();
    }
    if (!pages.length) fail('no screenshots were taken: a steps file needs at least one {"shot": "<name>"} step');
    await contactSheet(browser, outDir, pages, label);
  } finally {
    await browser.close();
  }
  const sha = git(root, ['rev-parse', 'HEAD']);
  const report = {
    label, sha, dirty: isDirty(root), ts: nowIso(), baseUrl: baseUrl || null, sizes, targets: targets || null,
    counts: { errors: pages.reduce((n, p) => n + p.errors.length, 0), warnings: pages.reduce((n, p) => n + p.warnings.length, 0), screens: pages.length },
    pages,
  };
  writeJson(path.join(outDir, 'report.json'), report);
  return report;
}

async function contactSheet(browser, outDir, pages, label) {
  if (!pages.length) return;
  const cards = pages
    .map((p) => {
      const data = fs.readFileSync(path.join(outDir, p.file)).toString('base64');
      const tone = p.errors.length ? '#c62828' : p.warnings.length ? '#b26a00' : '#2e7d32';
      return `<figure><img src="data:image/png;base64,${data}"><figcaption style="color:${tone}">${p.name} · ${p.width}x${p.height} · ${p.errors.length} errors, ${p.warnings.length} warnings</figcaption></figure>`;
    })
    .join('');
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:16px;font:14px system-ui;background:#f4f4f4}h1{font-size:16px}main{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;align-items:start}figure{margin:0;background:#fff;padding:8px;border-radius:6px}img{width:100%;max-height:900px;object-fit:cover;object-position:top;display:block;border:1px solid #ddd}figcaption{margin-top:6px}</style><h1>${label || ''}</h1><main>${cards}</main>`;
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: path.join(outDir, 'contact-sheet.png'), fullPage: true });
  await page.close();
}

export const readShots = (outDir) => readJson(path.join(outDir, 'report.json'), null);

// The files on disk must be the ones the tool measured, and not blank.
export function shotsIntegrity(outDir, report) {
  const problems = [];
  for (const p of report.pages) {
    const file = path.join(outDir, p.file);
    if (!fs.existsSync(file)) {
      problems.push(`${p.file} is missing`);
      continue;
    }
    const buf = fs.readFileSync(file);
    if (crypto.createHash('sha256').update(buf).digest('hex') !== p.sha256) problems.push(`${p.file} changed after it was measured`);
    else if (buf.length < 2000) problems.push(`${p.file} looks blank (${buf.length} bytes)`);
  }
  return problems;
}

export function summarize(report) {
  const lines = [`${report.counts.screens} screens, ${report.counts.errors} errors, ${report.counts.warnings} warnings`];
  for (const p of report.pages) {
    for (const e of p.errors) lines.push(`  error   ${p.name}@${p.width}: ${e}`);
    for (const w of p.warnings) lines.push(`  warning ${p.name}@${p.width}: ${w}`);
  }
  return lines.join('\n');
}
