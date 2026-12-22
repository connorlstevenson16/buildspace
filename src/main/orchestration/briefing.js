import { readFileSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { readFile } from '../files.js';
import { kindName } from '../../shared/team-view.js';

const templates = new Map(['sun', 'planet', 'moon', 'communication', 'workspace', 'review', 'advice'].map(name =>
  [name, readFileSync(new URL('./instructions/' + name + '.md', import.meta.url), 'utf8').trim()]));

export function briefing(agent, parent, policy, project, context = {}, edits = false) {
  const role = templates.get(agent.kind);
  if (!role || (agent.kind !== 'sun' && agent.parent !== parent?.id)) throw new Error('Missing agent identity.');
  return [templates.get(edits ? 'workspace' : 'communication'), role, JSON.stringify({
    project, policy, identity: { id: agent.id, kind: kindName[agent.kind].toLowerCase(), name: agent.name, role: agent.role,
      provider: agent.provider, model: agent.model, workspace: agent.workspace },
    reportsTo: parent ? { id: parent.id, name: parent.name, kind: kindName[parent.kind].toLowerCase() } : 'user', context,
  })].join('\n');
}

export function reviewPrompt(header, objective, reports, combined) {
  return [header, templates.get('review'), JSON.stringify({ objective, reports, combined })].join('\n');
}

export function advicePrompt(header, request) {
  return [header, templates.get('advice'), JSON.stringify({ request })].join('\n');
}

// Paths come exclusively from the local user's confirmation. Never follow a
// link, read an arbitrary provider-supplied path or store file bodies in SQLite.
export async function excerpts(root, paths = '') {
  if (typeof paths !== 'string' || paths.length > 2000) throw new Error('Invalid context selection.');
  const result = [];
  for (const rel of new Set(paths.split(/\r?\n/).map(s => s.trim()).filter(Boolean))) {
    const parts = rel.split(/[\\/]/);
    if (!/\.(md|txt|js|ts|jsx|tsx|mjs|cjs|css|html|py|rs|go|java|swift|kt|cs|rb|vue|sql)$/i.test(rel) ||
        parts.some(n => !n || /^(\.|node_modules$)|[:\0]|secret|credential|private.key|password/i.test(n))) {
      throw new Error('Choose relative source or Markdown files without secrets.');
    }
    let file = root;
    for (const part of parts) {
      file = path.join(file, part);
      const info = await fs.lstat(file);
      if (info.isSymbolicLink() || (info.isFile() && info.nlink !== 1)) throw new Error('Linked context file refused.');
    }
    const source = await readFile(root, rel);
    if (!source.editable || source.kind !== 'text') throw new Error('Context must be readable UTF-8 text.');
    if (/-----BEGIN .*PRIVATE KEY|\b(?:sk-|gh[pousr]_)[\w-]{16,}|(?:api[_-]?key|access[_-]?token|password)\s*[:=]\s*['"]?[^\s'"]{8}/i.test(source.text)) {
      throw new Error('Possible secret in selected context. Remove the file.');
    }
    result.push({ path: rel, excerpt: source.text.slice(0, 3500), truncated: source.text.length > 3500 });
    if (JSON.stringify(result).length > 14000) throw new Error('Choose fewer context files (14,000 characters total).');
  }
  return result;
}
