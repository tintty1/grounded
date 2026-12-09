// Verify: each ask that has a Verify line is checked on the real surface (the running app, API or CLI), after the
// recipe's doctor says the surface is up. A Verify counts only after it has been seen failing once, with the feature off.
import fs from 'node:fs';
import path from 'node:path';
import { TEST_RUNNER } from './plan.mjs';
import { dirtyFiles, fail, git, nowIso, readJson, sh, short, staleReason, tail, writeJson } from './util.mjs';

// The recipe is committed with the repo, so every worktree and every teammate's agent starts the app the same way.
export const RECIPE_FILE = 'grounded-verify.json';

export const RECIPE_TEMPLATE = {
  launch: 'TODO: the command that starts the app for checks, like "npm run dev -- --port ${GRD_PORT:-3000}". Run it as a background job.',
  doctor: 'TODO: a command that exits 0 only when the app answers, like "curl -fs localhost:${GRD_PORT:-3000}/health"',
  baseUrl: 'http://localhost:3000',
  seed: 'TODO: how to load test data, or "none"',
  login: 'TODO: how a check logs in (a test user, a saved Playwright session), or "none"',
  logs: 'TODO: where the app writes its logs while checks run',
  stop: 'TODO: how to stop it',
  worktrees: 'Each worktree runs its own copy: GRD_WORKTREE is set to the worktree folder name. Give each one its own port and database.',
};

const unfilled = (v) => typeof v !== 'string' || !v.trim() || /^\s*TODO:/.test(v);

export function readRecipe(root) {
  return readJson(path.join(root, RECIPE_FILE), null);
}

export function initRecipe(root) {
  const file = path.join(root, RECIPE_FILE);
  if (fs.existsSync(file)) fail(`${RECIPE_FILE} exists already: edit it`);
  writeJson(file, RECIPE_TEMPLATE);
  return file;
}

function recipeOrFail(root) {
  const r = readRecipe(root);
  if (!r) fail(`no ${RECIPE_FILE} at the repo root: \`grd verify init\`, fill it in, and commit it. It says how to start the app, check it is up, seed data and log in`);
  if (unfilled(r.doctor)) fail(`${RECIPE_FILE}: "doctor" is still TODO. It is the command that exits 0 only when the app answers`);
  return r;
}

const env = (root, recipe) => ({ ...process.env, GRD_WORKTREE: path.basename(root), ...(recipe.baseUrl ? { GRD_BASE_URL: recipe.baseUrl } : {}) });
const run = (root, recipe, cmd) => {
  const started = Date.now();
  const r = sh(cmd, { cwd: root, env: env(root, recipe) });
  return { ...r, seconds: Math.round((Date.now() - started) / 1000) };
};

const doctorFile = (dir) => path.join(dir, 'verify', 'doctor.json');
const recFile = (dir, pr, ask, kind = '') => path.join(dir, 'verify', pr, `${ask}${kind}.json`);

// The doctor first: a Verify against an app that is not up proves nothing.
export function runDoctor(root, dir) {
  const recipe = recipeOrFail(root);
  const r = run(root, recipe, recipe.doctor);
  const rec = { cmd: recipe.doctor, exit: r.code, sha: git(root, ['rev-parse', 'HEAD']), dirty: dirtyFiles(root).length > 0, ts: nowIso(), tail: tail(r.out, 15) };
  writeJson(doctorFile(dir), rec);
  return { rec, recipe };
}

export const doctorAdvice = (recipe) =>
  `the surface is not up (the doctor failed). Start it as a background job: ${unfilled(recipe.launch) ? `fill in "launch" in ${RECIPE_FILE}` : `\`${recipe.launch}\``}, wait until \`grd verify doctor\` passes, then run this again`;

// Every Verify command of this PR's asks, at HEAD, after the doctor. Manual steps are left for the owner.
export function runVerify(root, dir, pr, asks) {
  const withCmd = asks.filter((a) => a.verify?.cmd);
  if (!withCmd.length) return { doctor: null, results: [] };
  const { rec: doctor, recipe } = runDoctor(root, dir);
  if (doctor.exit !== 0) return { doctor, recipe, results: [], down: true };
  const results = withCmd.map((a) => {
    const r = run(root, recipe, a.verify.cmd);
    const log = path.join(dir, 'verify', pr, `${a.id}.log`);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, `$ ${a.verify.cmd}\n# at ${doctor.sha}${doctor.dirty ? ' (working tree dirty)' : ''}, doctor passed\n\n${r.out}\n# exit ${r.code}\n`);
    const rec = { ask: a.id, pr, cmd: a.verify.cmd, exit: r.code, sha: doctor.sha, dirty: doctor.dirty, doctor: true, seconds: r.seconds, ts: nowIso(), log: path.relative(dir, log) };
    writeJson(recFile(dir, pr, a.id), rec);
    return rec;
  });
  return { doctor, recipe, results };
}

// Seen failing once: the feature is switched off (a flag, the base branch's server), and the Verify must fail.
export function verifyRed(root, dir, pr, ask, why) {
  if (!ask.verify?.cmd) fail(`${ask.id} has no Verify command in the plan`);
  if (!why || why === true) fail('--why is required: how the feature was switched off for this run (flag off, the base branch running, the route removed)');
  // A Verify that fails because the app is down says nothing about the feature: the doctor must pass first.
  const { rec: doctor, recipe } = runDoctor(root, dir);
  if (doctor.exit !== 0) fail(doctorAdvice(recipe));
  const r = run(root, recipe, ask.verify.cmd);
  const rec = { ask: ask.id, pr, cmd: ask.verify.cmd, exit: r.code, why, doctor: true, sha: git(root, ['rev-parse', 'HEAD']), ts: nowIso(), tail: tail(r.out, 15) };
  if (r.code === 0) fail(`${ask.id}: the Verify passed with the feature off (${why}). It does not check the feature: make it fail when the ask is broken. Output:\n${rec.tail}`);
  writeJson(recFile(dir, pr, ask.id, '.red'), rec);
  return rec;
}

export function manualVerify(dir, pr, ask, done) {
  if (!ask.verify?.manual) fail(`${ask.id} has no \`Verify: manual: ...\` line in the plan`);
  const file = recFile(dir, pr, ask.id, '.manual');
  const prev = readJson(file, null);
  const rec = { ask: ask.id, pr, steps: ask.verify.manual, ts: prev?.ts || nowIso(), done: done && done !== true ? { what: done, ts: nowIso() } : prev?.done || null };
  writeJson(file, rec);
  return rec;
}

// Manual checks the owner still has to do: every manual Verify of a started PR with no --done record.
export function manualPending(dir, plan, prIds) {
  const out = [];
  for (const id of prIds) {
    const pr = plan.prs.find((p) => p.id === id);
    for (const askId of pr?.asks || []) {
      const ask = plan.asks.find((a) => a.id === askId);
      if (ask?.verify?.manual && !readJson(recFile(dir, id, askId, '.manual'), null)?.done) out.push({ pr: id, ask: askId, steps: ask.verify.manual });
    }
  }
  return out;
}

// An API line that names something a caller reaches from outside the process: an HTTP route, a CLI flag, a webhook,
// an event or message. An exported function is a contract too, but its tests are its real surface.
const SURFACE_API = /\b(GET|POST|PUT|PATCH|DELETE|route|endpoint|https?|url|webhook|cli|command|flag|event|payload|message|queue|graphql|grpc|rpc)\b|(^|\s)--[a-z]/i;
const reachesSurface = (api) => !!api && !/^none\b/i.test(api.trim()) && SURFACE_API.test(api);

// For finish: what blocks, what is only a warning, and the lines for the PR body.
// strict: a plan made with this version. An older plan in flight gets a warning for a missing Verify line, not a refusal.
export function verifyState(root, dir, pr, asks, { strict = true } = {}) {
  const errors = [];
  const warnings = [];
  const notRed = [];
  const pending = [];
  const verified = [];
  const surface = pr.ui.length || reachesSurface(pr.api);
  const withVerify = asks.filter((a) => a.verify);
  if (surface && !withVerify.length)
    (strict ? errors : warnings).push(`verify: ${pr.id} has a ${pr.ui.length ? 'UI:' : 'API:'} line, but none of its asks has a Verify: line. Add one to the ask that covers it: a check on the running app (shared/verify.md), or \`Verify: manual: <steps>\``);
  for (const a of withVerify) {
    if (a.verify.manual) {
      const rec = readJson(recFile(dir, pr.id, a.id, '.manual'), null);
      if (!rec?.done) pending.push({ ask: a.id, steps: a.verify.manual });
      else verified.push({ ask: a.id, manual: true, what: rec.done.what });
      continue;
    }
    if (TEST_RUNNER.test(a.verify.cmd)) continue; // checkPlan reports it
    const rec = readJson(recFile(dir, pr.id, a.id), null);
    let problem = null;
    if (!rec) problem = 'no run: start the app, then `grd verify`';
    else if (rec.cmd !== a.verify.cmd) problem = `it ran \`${rec.cmd}\`, but the plan says \`${a.verify.cmd}\`: \`grd verify\` again`;
    else if (rec.exit !== 0) problem = `it failed (exit ${rec.exit}), see ${rec.log}`;
    else if (rec.dirty) problem = 'it ran on uncommitted code: commit, then `grd verify` again';
    else {
      const stale = staleReason(root, rec.sha);
      if (stale) problem = `stale (${stale}): \`grd verify\` again`;
    }
    if (problem) errors.push(`verify ${a.id}: ${problem}`);
    else verified.push({ ask: a.id, sha: rec.sha });
    const red = readJson(recFile(dir, pr.id, a.id, '.red'), null);
    if (!red || red.cmd !== a.verify.cmd || red.exit === 0 || !red.doctor) notRed.push(a.id);
  }
  return { errors, warnings, notRed, pending, verified };
}

export const verifySummary = (v) =>
  v.verified.length
    ? `${v.verified.map((x) => (x.manual ? `${x.ask} checked by the owner (${x.what})` : `${x.ask} on the running app at ${short(x.sha)}`)).join(', ')}`
    : '';
