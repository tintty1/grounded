// Fast checks at HEAD: the project's unit tests, lint and typecheck. Not the integration or e2e suites: those are for CI.
// A PR can break code it never touched; the proofs only cover the asks. This is the cheap net under them.
import fs from 'node:fs';
import path from 'node:path';
import { runAtHead } from './evidence.mjs';
import { dirtyFiles, fail, git, nowIso, readJson, staleReason, tail, writeJson } from './util.mjs';

export const CHECK_KINDS = ['unit', 'lint', 'typecheck'];

export const HOW_TO_SET =
  'set the repo\'s fast checks: `grd config set check.unit "<unit test command>"`, plus check.lint and check.typecheck when the repo has them. A repo with none: `grd config set check.none "<why>"`';

const checkFile = (dir, pr) => path.join(dir, 'check', `${pr}.json`);
export const readCheck = (dir, pr) => readJson(checkFile(dir, pr), null);

// The commands this repo configured, in a fixed order. Only text counts (`true` from `config set` does not).
export function configuredChecks(config) {
  return CHECK_KINDS.filter((k) => typeof config.check?.[k] === 'string' && config.check[k].trim()).map((k) => ({ kind: k, cmd: config.check[k].trim() }));
}

// The reason a repo opted out of checks, or null. `check.none true` counts too, with no reason.
export function optedOut(config) {
  const v = config.check?.none;
  if (v === true) return 'no reason given';
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

// Run every configured check from the repo root at HEAD and record the commit, exit codes and logs.
// A check that passed at this commit before (as a proof, say) is reused; `given` maps a command to a result run elsewhere.
export function runChecks(root, dir, pr, config, given = new Map()) {
  const checks = configuredChecks(config);
  if (!checks.length) fail(`no check command is configured: ${HOW_TO_SET}`);
  const dirty = dirtyFiles(root).length > 0;
  const sha = git(root, ['rev-parse', 'HEAD']);
  fs.mkdirSync(path.join(dir, 'check'), { recursive: true });
  const results = [];
  for (const { kind, cmd } of checks) {
    const r = runAtHead(root, dir, cmd, given.get(cmd));
    const log = path.join(dir, 'check', `${pr}-${kind}.log`);
    fs.writeFileSync(log, `$ ${cmd}\n# at ${sha}${dirty ? ' (working tree dirty)' : ''}${r.cached ? ' (reused: it passed at this commit before)' : ''}\n\n${r.out}\n# exit ${r.code}\n`);
    results.push({ kind, cmd, exit: r.code, seconds: r.seconds ?? 0, cached: !!r.cached, log: path.relative(dir, log), tail: tail(r.out, 15) });
  }
  const rec = { pr, sha, dirty, ts: nowIso(), results: results.map(({ tail: _t, ...r }) => r), ok: results.every((r) => r.exit === 0) };
  writeJson(checkFile(dir, pr), rec);
  return { rec, results };
}

// Why the last check run does not count for finish, or null when it does. `none` when the repo opted out.
export function checkProblem(root, dir, pr, config) {
  const checks = configuredChecks(config);
  if (!checks.length) return optedOut(config) ? null : `no check command is configured: ${HOW_TO_SET}`;
  const rec = readCheck(dir, pr);
  if (!rec) return 'no run: `grd check` runs the unit tests, lint and typecheck at HEAD';
  const failed = rec.results.find((r) => r.exit !== 0);
  if (failed) return `${failed.kind} failed (exit ${failed.exit}), see ${failed.log}: fix it, commit, then \`grd check\` again`;
  if (rec.dirty) return 'it ran on uncommitted code: commit, then `grd check` again';
  const same = rec.results.length === checks.length && rec.results.every((r, i) => r.kind === checks[i].kind && r.cmd === checks[i].cmd);
  if (!same) return 'the check commands changed since it ran: `grd check` again';
  const stale = staleReason(root, rec.sha);
  if (stale) return `stale (${stale}): \`grd check\` again`;
  return null;
}
