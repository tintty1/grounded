// Fast checks at HEAD: the project's unit tests, lint and typecheck. Not the integration or e2e suites: those are for CI.
// A PR can break code it never touched; the proofs only cover the asks. This is the cheap net under them.
import fs from 'node:fs';
import path from 'node:path';
import { creditNote, runAtHead } from './evidence.mjs';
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

// The proofs this PR recorded at sha on a clean tree, by command (trimmed): the first ask that ran each, and its result.
function proofRuns(dir, pr, sha) {
  const firsts = new Map();
  const given = new Map();
  const d = path.join(dir, 'evidence', pr);
  const files = fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.json') && !f.endsWith('.red.json')).sort() : [];
  for (const f of files) {
    const rec = readJson(path.join(d, f), null);
    if (!rec?.cmd || rec.sha !== sha || rec.dirty || firsts.has(rec.cmd.trim())) continue;
    const log = rec.log ? path.join(dir, rec.log) : null;
    firsts.set(rec.cmd.trim(), rec.ask);
    given.set(rec.cmd.trim(), { code: rec.exit, out: log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', seconds: rec.seconds ?? 0 });
  }
  return { firsts, given };
}

// Run every configured check from the repo root at HEAD and record the commit, exit codes and logs.
// A check that passed at this commit before (as a proof, say) is reused; `given` maps a command (trimmed) to a result
// run elsewhere. On a clean tree a command runs once per commit: a check whose exact command (trimmed) another item ran
// at this commit, a proof or an earlier check, is credited from that run, failed or not. `firsts` maps each command to
// the item that ran it (grd prove passes it); on its own, grd check reads the proofs recorded at this commit.
export function runChecks(root, dir, pr, config, given = new Map(), firsts = null) {
  const checks = configuredChecks(config);
  if (!checks.length) fail(`no check command is configured: ${HOW_TO_SET}`);
  const dirty = dirtyFiles(root).length > 0;
  const sha = git(root, ['rev-parse', 'HEAD']);
  fs.mkdirSync(path.join(dir, 'check'), { recursive: true });
  const known = firsts ? { firsts: new Map(firsts), given: new Map(given) } : dirty ? { firsts: new Map(), given: new Map(given) } : proofRuns(dir, pr, sha);
  if (!firsts) for (const [k, v] of given) if (!known.given.has(k)) known.given.set(k, v);
  const results = [];
  for (const { kind, cmd } of checks) {
    const key = cmd.trim();
    const first = dirty ? null : known.firsts.get(key);
    const credited = first && first !== kind ? first : null;
    const r = runAtHead(root, dir, cmd, credited ? known.given.get(key) : given.get(key));
    if (!dirty && !first) {
      known.firsts.set(key, kind);
      known.given.set(key, r);
    }
    const note = credited ? `\n# ${creditNote(credited)}` : r.cached ? ' (reused: it passed at this commit before)' : '';
    const log = path.join(dir, 'check', `${pr}-${kind}.log`);
    fs.writeFileSync(log, `$ ${cmd}\n# at ${sha}${dirty ? ' (working tree dirty)' : ''}${note}\n\n${r.out}\n# exit ${r.code}\n`);
    results.push({
      kind, cmd, exit: r.code, seconds: r.seconds ?? 0, cached: !credited && !!r.cached, log: path.relative(dir, log), tail: tail(r.out, 15),
      ...(credited ? { credited } : {}),
    });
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
