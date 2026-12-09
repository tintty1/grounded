// The mechanical half of unslop, for the PR body grd writes: dashes used as punctuation and words that read as
// generated. The body is built from the plan and the decision rows, so a hit is fixed there.
const WORDS = [
  'additionally', 'crucial', 'delve', 'delves', 'enhance', 'enhances', 'foster', 'landscape', 'pivotal', 'showcase', 'showcases', 'testament',
  'underscore', 'underscores', 'vibrant', 'leverage', 'leverages', 'leveraging', 'utilize', 'utilizes', 'utilizing', 'seamless', 'seamlessly', 'robust', 'simply', 'easy', 'easily',
];
const PHRASES = [];

// Text outside code spans and URLs: a word inside `backticks` is a name, not prose.
const prose = (line) => line.replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ');

export function lintProse(text) {
  const hits = [];
  text.split('\n').forEach((raw, i) => {
    const line = prose(raw);
    if (/[—–]/.test(line)) hits.push({ line: i + 1, term: 'a dash used as punctuation (— or –): use a period or a comma', text: raw.trim() });
    for (const w of WORDS) if (new RegExp(`(^|[^\\w-])${w}([^\\w-]|$)`, 'i').test(line)) hits.push({ line: i + 1, term: `"${w}"`, text: raw.trim() });
    for (const p of PHRASES) if (line.toLowerCase().includes(p)) hits.push({ line: i + 1, term: `"${p}"`, text: raw.trim() });
  });
  return hits;
}
