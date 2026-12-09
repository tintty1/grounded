// Claude Code hooks. They act only in away mode: when the owner is here they let everything through.
//   PreToolUse on AskUserQuestion: the question popup is refused, with the ask test as the reason.
//   Stop: a turn may not end on a question unless a blocker was recorded this turn with grd block, or the budget is spent.
// stop_hook_active means the hook already sent the agent back once: let it stop, so the hook never loops.
import fs from 'node:fs';
import path from 'node:path';
import { awayState, readBlocks } from './away.mjs';
import { budgetInfo } from './yolo.mjs';
import { gdDir, git, readJson } from './util.mjs';

export const ASK_TEST = `The owner is away (grd away), so do not ask. Apply the ask test: pick what a senior engineer on this team would pick 9 times in 10 (the repo's conventions, the nearest existing screen or endpoint, the Recommended option), keep it cheap to switch, log it with \`grd decide add "<choice>" --why "<reason>" --confidence guess --reverse cheap|costly\`, and carry on. It goes on the Open for you list. Only an irreversible or outward action, product direction with no default, or a real contradiction may wait: record it with \`grd block "<question>" --why irreversible|direction|contradiction\`, finish every piece of work that does not depend on it, then stop.`;

export function preAskHook() {
  if (!awayState()) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: ASK_TEST } };
}

const textOf = (content) =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n') : '';

function readTranscript(file) {
  if (!file || !fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

// A message the owner typed: a user turn with text, not a tool result or a harness note.
const isOwnerTurn = (e) =>
  e.type === 'user' && !e.isMeta && (typeof e.message?.content === 'string' || (Array.isArray(e.message?.content) && e.message.content.some((c) => c?.type === 'text') && !e.message.content.some((c) => c?.type === 'tool_result')));

export function lastAssistantText(input, entries = readTranscript(input.transcript_path)) {
  if (typeof input.last_assistant_message === 'string') return input.last_assistant_message;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (isOwnerTurn(e)) return '';
    if (e.type === 'assistant') {
      const t = textOf(e.message?.content);
      if (t.trim()) return t;
    }
  }
  return '';
}

export function lastOwnerTurnTs(entries) {
  for (let i = entries.length - 1; i >= 0; i--) if (isOwnerTurn(entries[i])) return Date.parse(entries[i].timestamp) || null;
  return null;
}

// Does the message end by asking the owner something? The last paragraph is what the owner would have to answer.
export function asksQuestion(text) {
  const last = String(text || '').trim().split(/\n\s*\n/).filter((p) => p.trim()).at(-1) || '';
  const plain = last.replace(/[*_`>#)\]\s]+$/g, '');
  if (/\?$/.test(plain)) return true;
  return /\b(should I|shall I|do you want|would you like|want me to|let me know (if|whether|which|what|how)|which (option|one) (do you|should)|can you confirm|please confirm|waiting for your)\b/i.test(last);
}

function budgetSpent(root) {
  const cur = path.join(gdDir(root), 'current');
  if (!fs.existsSync(cur)) return false;
  const state = readJson(path.join(gdDir(root), 'features', fs.readFileSync(cur, 'utf8').trim(), 'state.json'), {});
  return !!budgetInfo(state)?.spent;
}

export function stopHook(input, cwd) {
  if (!awayState() || input.stop_hook_active) return null;
  const entries = readTranscript(input.transcript_path);
  if (!asksQuestion(lastAssistantText(input, entries))) return null;
  const root = git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
  if (!root) return null; // grd block needs a repository: a reason the agent cannot act on would only bounce
  if (budgetSpent(root)) return null;
  const since = lastOwnerTurnTs(entries);
  if (readBlocks(root).some((b) => !b.resolved && (!since || Date.parse(b.ts) >= since))) return null;
  return { decision: 'block', reason: `Your last message asks the owner a question, and the owner is away. ${ASK_TEST}` };
}

// Are the hooks in the user's Claude Code settings? Without them away mode is advice, not enforced.
export function hooksInstalled(cwd = process.cwd()) {
  const user = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME || '', '.claude');
  const root = git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
  const files = [path.join(user, 'settings.json'), ...(root ? ['settings.json', 'settings.local.json'].map((f) => path.join(root, '.claude', f)) : [])];
  const read = (f) => {
    try {
      return fs.readFileSync(f, 'utf8');
    } catch {
      return '';
    }
  };
  const text = files.map(read).join('\n');
  return /hook stop/.test(text) && /hook pre-ask/.test(text);
}
