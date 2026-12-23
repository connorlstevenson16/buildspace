// An AI hands out a task as one long line, because it travels as one command. This finds the parts
// in it, so the user can skim it as labels, numbered points and bullets. Every word stays, in order:
// this is what they approve. Pure, so it can be tested.
// → [{ kind: 'label' | 'text', text } | { kind: 'point', n: number or null, text, more: [text] }]
const ABBREVIATION = /(^|[\s(])(e\.g|i\.e|etc|vs|approx|incl|mr|mrs|ms|dr|no|st)\.$/i;
const LABEL = /(^|[.!?:;)]\s+)([A-Z][A-Z0-9/&-]*(?: [A-Z0-9/&-]+){0,5}(?: \([^()]{1,60}\)[.:]|:))(?=\s|$)/g;
const count = (s, c) => s.split(c).length - 1;
const open = s => count(s, '`') % 2 || count(s, '"') % 2 || count(s, '(') > count(s, ')') || count(s, '“') > count(s, '”');

export function sentences(text) {
  const out = [];
  let now = '';
  for (const part of text.trim().split(/(?<=[.!?]["”’)`]?)\s+(?=["“(`]?[\p{Lu}\d])/u)) {
    now = now ? now + ' ' + part : part;
    if (open(now) || ABBREVIATION.test(now)) continue; // in the middle of a quote, or not an end at all
    out.push(now);
    now = '';
  }
  return now ? [...out, now] : out;
}

function point(text, n = null) {
  const all = sentences(text);
  return all.length > 2 || (all.length > 1 && text.length > 160) ? { kind: 'point', n, text: all[0], more: all.slice(1) } : { kind: 'point', n, text: text.trim(), more: [] };
}
function prose(text) {
  const all = sentences(text);
  return all.length > 1 ? all.map(s => ({ kind: 'point', n: null, text: s, more: [] })) : all[0] ? [{ kind: 'text', text: all[0] }] : [];
}
// "(1) … (2) …", only when it really counts up from one.
function numbered(text) {
  const marks = [];
  for (const m of text.matchAll(/(?:^|\s)\((\d{1,2})\)\s/g)) if (+m[1] === marks.length + 1) marks.push({ at: m.index, from: m.index + m[0].length });
  if (marks.length < 2) return prose(text);
  return [...prose(text.slice(0, marks[0].at)), ...marks.map((m, i) => point(text.slice(m.from, marks[i + 1]?.at), i + 1))];
}

export function outline(body) {
  const out = [];
  for (const line of String(body ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const listed = /^(\s*)(?:[-*•]|(\d{1,3})[.)])\s+(.+)$/.exec(line), title = /^#{1,6}\s+(.+)$/.exec(line);
    if (title) { out.push({ kind: 'label', text: title[1].trim() }); continue; }
    if (listed) {
      const before = out.at(-1);
      if (listed[1].length > 1 && before?.kind === 'point' && !listed[2]) before.more.push(listed[3].trim());
      else out.push(point(listed[3], listed[2] ? +listed[2] : null));
      continue;
    }
    let from = 0;
    for (const m of line.matchAll(LABEL)) {
      if (m[2].replace(/\(.*/, '').replace(/[^A-Z]/g, '').length < 3) continue; // too short to be a heading
      const at = m.index + m[1].length;
      out.push(...numbered(line.slice(from, at)), { kind: 'label', text: m[2] });
      from = at + m[2].length;
    }
    out.push(...numbered(line.slice(from)));
  }
  return out;
}
