// Verify: each ask that has a Verify line is checked on the real surface (the running app, API or CLI), after the
// recipe's doctor says the surface is up. A Verify counts only after it has been seen failing once, with the feature off.
import fs from 'node:fs';
import path from 'node:path';
import { buildFile, builtAt } from './evidence.mjs';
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

// A library or engine has no server: its surface is the built artifact, loaded through the host loader its users use.
// launch builds it, doctor checks it exists, and each Verify is a script that loads it through that host.
export const LIBRARY_TEMPLATE = {
  kind: 'library',
  launch: 'TODO: the build command that makes the artifact, like "cargo build --release" or "npm run build"',
  doctor: 'TODO: a command that exits 0 only when the built artifact exists, like "test -s dist/runtime.wasm"',
  host: 'TODO: the loader users load the artifact through (a Node or Python host, a browser page). Each Verify is a script that loads the built artifact through it, never the unit-test runner',
  logs: 'TODO: where the Verify scripts write their output',
  worktrees: 'Each worktree builds its own artifact: GRD_WORKTREE is set to the worktree folder name.',
};

const isLibrary = (recipe) => recipe?.kind === 'library';

const unfilled = (v) => typeof v !== 'string' || !v.trim() || /^\s*TODO:/.test(v);

export function readRecipe(root) {
  return readJson(path.join(root, RECIPE_FILE), null);
}

// The recipe when it is a library's, else null (no recipe, an app recipe, or one that does not parse: verify reports that).
export function libraryRecipe(root) {
  try {
    const r = readRecipe(root);
    return isLibrary(r) ? r : null;
  } catch {
    return null;
  }
}

export function initRecipe(root, kind = 'app') {
  if (kind !== 'app' && kind !== 'library') fail(`--kind is app (the default) or library, not ${kind}`);
  const file = path.join(root, RECIPE_FILE);
  if (fs.existsSync(file)) fail(`${RECIPE_FILE} exists already: edit it`);
  writeJson(file, kind === 'library' ? LIBRARY_TEMPLATE : RECIPE_TEMPLATE);
  return file;
}

function recipeOrFail(root) {
  const r = readRecipe(root);
  if (!r) fail(`no ${RECIPE_FILE} at the repo root: \`grd verify init\`, fill it in, and commit it. It says how to start the app, check it is up, seed data and log in`);
  if (unfilled(r.doctor)) fail(`${RECIPE_FILE}: "doctor" is still TODO. It is the command that exits 0 only when ${isLibrary(r) ? 'the built artifact exists' : 'the app answers'}`);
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

export const doctorAdvice = (recipe, { built = false } = {}) => {
  const launch = unfilled(recipe.launch) ? `fill in "launch" in ${RECIPE_FILE}` : `\`${recipe.launch}\``;
  if (isLibrary(recipe) && built) return `the build passed, but the doctor failed: check that \`${recipe.doctor}\` looks at what ${launch} builds`;
  return isLibrary(recipe)
    ? `the artifact is not built (the doctor failed). Build it: ${launch}, then run this again`
    : `the surface is not up (the doctor failed). Start it as a background job: ${launch}, wait until \`grd verify doctor\` passes, then run this again`;
};

// A library's artifact is built from HEAD before each Verify run and before grd prove's proofs, so nothing is checked
// against an artifact built from an older commit. launch is the build command: running it again on the same code
// rebuilds the same artifact. The record says at which commit it ran, on a clean tree or not, and what it wrote that
// git sees.
export function buildArtifact(root, dir, recipe) {
  if (unfilled(recipe.launch)) fail(`${RECIPE_FILE}: "launch" is still TODO. For a library it is the build command grd runs before each Verify`);
  const before = dirtyFiles(root);
  const sha = git(root, ['rev-parse', 'HEAD']);
  const r = run(root, recipe, recipe.launch);
  const wrote = dirtyFiles(root).filter((f) => !before.includes(f));
  const rec = { cmd: recipe.launch, exit: r.code, sha, dirty: before.length > 0, wrote, ts: new Date().toISOString(), seconds: r.seconds, tail: tail(r.out, 15) };
  writeJson(buildFile(root, dir), rec);
  return rec;
}

// Why a build does not count, or null.
export const buildProblem = (build) =>
  build.exit !== 0
    ? `the build failed (exit ${build.exit}): \`${build.cmd}\`. Fix it, then run this again. Last lines:\n${build.tail}`
    : build.wrote.length
      ? `the build writes files git sees (${build.wrote.join(', ')}): gitignore them, then run this again`
      : build.dirty
        ? 'the build ran on uncommitted code: commit, then run this again'
        : null;

// Every Verify command of this PR's asks, at HEAD, after the doctor (and for a library, after building the artifact).
// Manual steps are left for the owner.
// given: a build grd prove ran already at this commit.
export function runVerify(root, dir, pr, asks, { build: given } = {}) {
  const withCmd = asks.filter((a) => a.verify?.cmd);
  if (!withCmd.length) return { doctor: null, results: [] };
  const first = recipeOrFail(root);
  const build = isLibrary(first) ? given || buildArtifact(root, dir, first) : null;
  // A build on uncommitted code still runs the Verify, like an app's: its records say dirty, and finish refuses them.
  if (build && (build.exit !== 0 || build.wrote.length)) return { build, recipe: first, results: [], buildFailed: true };
  const { rec: doctor, recipe } = runDoctor(root, dir);
  if (doctor.exit !== 0) return { doctor, recipe, build, results: [], down: true };
  const results = withCmd.map((a) => {
    const r = run(root, recipe, a.verify.cmd);
    const log = path.join(dir, 'verify', pr, `${a.id}.log`);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, `$ ${a.verify.cmd}\n# at ${doctor.sha}${doctor.dirty ? ' (working tree dirty)' : ''}, doctor passed\n\n${r.out}\n# exit ${r.code}\n`);
    const rec = {
      ask: a.id, pr, cmd: a.verify.cmd, exit: r.code, sha: doctor.sha, dirty: doctor.dirty, doctor: true, ...(build ? { kind: 'library', built: builtAt(root, dir) } : {}),
      seconds: r.seconds, ts: nowIso(), log: path.relative(dir, log),
    };
    writeJson(recFile(dir, pr, a.id), rec);
    return rec;
  });
  return { build, doctor, recipe, results };
}

// Seen failing once: the feature is switched off (a flag, the base branch's server), and the Verify must fail.
export function verifyRed(root, dir, pr, ask, why) {
  if (!ask.verify?.cmd) fail(`${ask.id} has no Verify command in the plan`);
  if (!why || why === true) fail('--why is required: how the feature was switched off for this run (flag off, the base branch running, the route removed)');
  // A Verify that fails because the app is down says nothing about the feature: the doctor must pass first.
  const { rec: doctor, recipe } = runDoctor(root, dir);
  if (doctor.exit !== 0) fail(doctorAdvice(recipe));
  // A library's red run is on an artifact grd did not build at HEAD (the base's): no proof may trust that build now.
  const build = isLibrary(recipe) ? readJson(buildFile(root, dir), null) : null;
  if (build) writeJson(buildFile(root, dir), { ...build, invalid: `grd verify red ${ask.id} ran on another artifact` });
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
  const library = !!libraryRecipe(root);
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
    if (!rec) problem = library ? 'no run: `grd verify` builds the artifact, then runs the Verify' : 'no run: start the app, then `grd verify`';
    else if (rec.cmd !== a.verify.cmd) problem = `it ran \`${rec.cmd}\`, but the plan says \`${a.verify.cmd}\`: \`grd verify\` again`;
    else if (rec.exit !== 0) problem = `it failed (exit ${rec.exit}), see ${rec.log}`;
    else if (rec.dirty) problem = 'it ran on uncommitted code: commit, then `grd verify` again';
    else if (rec.kind === 'library' && rec.built !== rec.sha) problem = `it ran on an artifact not built at ${short(rec.sha)}: \`grd verify\` builds it first`;
    else {
      const stale = staleReason(root, rec.sha);
      if (stale) problem = `stale (${stale}): \`grd verify\` again`;
    }
    if (problem) errors.push(`verify ${a.id}: ${problem}`);
    else verified.push({ ask: a.id, sha: rec.sha, library: rec.kind === 'library' });
    const red = readJson(recFile(dir, pr.id, a.id, '.red'), null);
    if (!red || red.cmd !== a.verify.cmd || red.exit === 0 || !red.doctor) notRed.push(a.id);
  }
  return { errors, warnings, notRed, pending, verified };
}

export const verifySummary = (v) =>
  v.verified.length
    ? `${v.verified.map((x) => (x.manual ? `${x.ask} checked by the owner (${x.what})` : `${x.ask} on the ${x.library ? 'built artifact' : 'running app'} at ${short(x.sha)}`)).join(', ')}`
    : '';
