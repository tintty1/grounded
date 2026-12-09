// Away mode and blockers. When the owner is away, nothing waits for an answer unless a blocker was written down:
// a question goes through the ask test, is decided, logged, and listed in Open for you.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { currentBranch, ensureExcluded, fail, gdDir, nowIso, readJson, withLock, writeJson } from './util.mjs';

// Away is about the person, not a repo: one flag for every session on this machine.
export const homeDir = () => process.env.GRD_HOME || path.join(os.homedir(), '.grounded');
const awayFile = () => path.join(homeDir(), 'away.json');

const iso = (d) => d.toISOString().replace(/\.\d+Z$/, 'Z');

// A time the owner typed: +4h, +90m, HH:MM (today, or tomorrow when that has passed), or an ISO date.
export function parseTime(text, now = new Date()) {
  const t = String(text ?? '').trim();
  let m = t.match(/^\+(\d+(?:\.\d+)?)\s*(h|m)$/i);
  if (m) return new Date(now.getTime() + Number(m[1]) * (m[2].toLowerCase() === 'h' ? 3600e3 : 60e3));
  m = t.match(/^(\d{1,2}):(\d{2})$/);
  if (m) {
    const d = new Date(now);
    d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    if (d <= now) d.setDate(d.getDate() + 1);
    return d;
  }
  const d = new Date(t);
  if (!t || Number.isNaN(d.getTime())) fail(`cannot read the time "${text}": use HH:MM, +4h, +90m or an ISO date`);
  return d;
}

// The away record, or null when the owner is here (no flag, or its end time has passed).
export function awayState(now = Date.now()) {
  const a = readJson(awayFile(), null);
  if (!a) return null;
  if (a.until && Date.parse(a.until) <= now) return null;
  return a;
}

export function setAway({ until = null, reason = '' } = {}) {
  const rec = { since: nowIso(), until: until ? iso(until) : null, reason };
  writeJson(awayFile(), rec);
  return rec;
}

export function setHere() {
  const was = readJson(awayFile(), null);
  fs.rmSync(awayFile(), { force: true });
  return was;
}

// Blockers live per repository, so a hook started in that repo can find them. No feature is needed.
const blocksFile = (root) => path.join(gdDir(root), 'blocks.json');
export const BLOCK_WHY = ['irreversible', 'direction', 'contradiction'];

export const readBlocks = (root) => readJson(blocksFile(root), []);
export const openBlocks = (root) => readBlocks(root).filter((b) => !b.resolved);

export function addBlock(root, question, why) {
  if (!question?.trim()) fail('give the question: grd block "<question>" --why irreversible|direction|contradiction');
  if (!BLOCK_WHY.includes(why))
    fail(`--why must be one of ${BLOCK_WHY.join(', ')}. Anything else is decided with the ask test, logged with \`grd decide add\`, and listed in Open for you`);
  ensureExcluded(root);
  fs.mkdirSync(gdDir(root), { recursive: true });
  return withLock(blocksFile(root), () => {
    const all = readBlocks(root);
    const branch = currentBranch(root);
    const b = { id: `B${all.length + 1}`, question: question.trim(), why, branch, ts: nowIso(), resolved: null };
    all.push(b);
    writeJson(blocksFile(root), all);
    return b;
  });
}

export function resolveBlock(root, id, answer) {
  if (!answer?.trim()) fail(`give the answer: grd block resolve ${id || 'B1'} "<what the owner decided>"`);
  return withLock(blocksFile(root), () => {
    const all = readBlocks(root);
    const b = all.find((x) => x.id === id);
    if (!b) fail(`no blocker ${id}: ${all.map((x) => x.id).join(', ') || 'none recorded'}`);
    b.resolved = { answer: answer.trim(), ts: nowIso() };
    writeJson(blocksFile(root), all);
    return b;
  });
}
