// Investigation cards: investigate toward a decision, with a stop rule and a timebox.
import fs from 'node:fs';
import path from 'node:path';
import { fail, nowIso, readJson, writeJson } from './util.mjs';

const CARD = (id, question, timebox) => `# ${id}: ${question}

## Decision
TODO: the decision this investigation serves. If no answer would change it, stop now.

## Options
TODO: 2-3 options, one per line, each with "wrong if ...".

## Cheapest experiment
TODO: the cheapest thing to run that tells the options apart (knockout, predict-then-run, cochange, git log -L, ask the owner).

## Prediction
TODO: what you expect the experiment to show, written before you run it.

## Timebox
${timebox} minutes. When it runs out: ask the owner one question with your guess, or pick the cheapest reversible option and log it with \`grd decide\`.

## Notes
`;

const indexFile = (dir) => path.join(dir, 'investigations', 'index.json');

export function listInvestigations(dir) {
  return readJson(indexFile(dir), []);
}

export function openInvestigation(dir, question, timebox = 30, pr = null) {
  if (!question) fail('give the question as text');
  if (!(Number(timebox) > 0)) fail('--timebox is a number of minutes');
  const list = listInvestigations(dir);
  const id = `I${list.length + 1}`;
  const card = path.join(dir, 'investigations', `${id}.md`);
  fs.mkdirSync(path.dirname(card), { recursive: true });
  fs.writeFileSync(card, CARD(id, question, timebox));
  list.push({ id, pr, question, opened: nowIso(), timebox: Number(timebox), closed: null, answer: null, changedChoice: null });
  writeJson(indexFile(dir), list);
  return { id, card };
}

export function cardErrors(dir, id) {
  const card = path.join(dir, 'investigations', `${id}.md`);
  if (!fs.existsSync(card)) fail(`no card ${id}`);
  const text = fs.readFileSync(card, 'utf8');
  const errors = [];
  for (const s of ['Decision', 'Options', 'Cheapest experiment', 'Prediction']) {
    const m = text.match(new RegExp(`^## ${s}\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm'));
    if (!m || !m[1].trim() || /^\s*TODO:/m.test(m[1])) errors.push(`${id}: "${s}" is not filled in`);
  }
  return errors;
}

export function closeInvestigation(dir, id, { answer, changed, decision }) {
  const list = listInvestigations(dir);
  const item = list.find((i) => i.id === id);
  if (!item) fail(`no investigation ${id}`);
  if (item.closed) fail(`${id} is already closed`);
  if (!answer) fail('--answer is required: what did the experiment show');
  if (!['yes', 'no'].includes(changed)) fail('--changed must be yes or no: did the answer change your choice');
  const errors = cardErrors(dir, id);
  if (errors.length) fail(`fill in the card before closing it:\n  ${errors.join('\n  ')}`);
  Object.assign(item, { closed: nowIso(), answer, changedChoice: changed, decision: decision || null });
  writeJson(indexFile(dir), list);
  fs.appendFileSync(path.join(dir, 'investigations', `${id}.md`), `\n## Answer (${item.closed})\n${answer}\nChanged the choice: ${changed}${decision ? `\nDecision: ${decision}` : ''}\n`);
  return item;
}

// Stop before experimenting: no answer would change the choice. Only the Decision section has to be written.
export function dropInvestigation(dir, id, why) {
  const list = listInvestigations(dir);
  const item = list.find((i) => i.id === id);
  if (!item) fail(`no investigation ${id}`);
  if (item.closed) fail(`${id} is already closed`);
  if (!why) fail('--why is required: why no answer would change the choice');
  const decisionMissing = cardErrors(dir, id).find((e) => e.includes('"Decision"'));
  if (decisionMissing) fail(`write the Decision section first: ${decisionMissing}`);
  Object.assign(item, { closed: nowIso(), answer: `dropped: ${why}`, changedChoice: 'no' });
  writeJson(indexFile(dir), list);
  fs.appendFileSync(path.join(dir, 'investigations', `${id}.md`), `\n## Dropped (${item.closed})\n${why}\n`);
  return item;
}

export function minutesOpen(item, now = Date.now()) {
  return Math.round((now - Date.parse(item.opened)) / 60000);
}
