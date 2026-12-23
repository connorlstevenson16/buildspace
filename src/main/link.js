// Private lines between BuildSpace and the terminals it opened. Each terminal gets
// its own folder, and the folder decides who is asking: a request can't name another
// agent. Plain files only. No server, port or pipe that anything else could reach.
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { commands } from './crew-rules.js';

const LIMIT = 32 * 1024;
const ASK = /^ask-([0-9a-f-]{36})\.json$/;

// → { command, args } or null. Only the known commands and short text get through.
export function parseRequest(raw) {
  let body;
  try { body = JSON.parse(raw); } catch { return null; }
  if (!body || !commands.includes(body.command)) return null;
  const args = {};
  for (const key of ['name', 'with', 'task', 'after', 'agent', 'report', 'new', 'why', 'level', 'model', 'pid']) {
    const value = body.args?.[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.includes('\0')) return null;
    args[key] = value.trim();
  }
  return { command: body.command, args };
}

function readRequest(file) {
  const info = lstatSync(file);
  if (!info.isFile() || info.size > LIMIT) return null; // never follow a link out of the folder
  const fd = openSync(file, 'r');
  try {
    if (fstatSync(fd).ino !== info.ino) return null;
    const buffer = Buffer.alloc(info.size);
    return parseRequest(buffer.toString('utf8', 0, readSync(fd, buffer, 0, info.size, 0)));
  } finally { closeSync(fd); }
}

// `settled(who, id, taken)`: was the answer picked up? A command that was stopped never does.
// `asks(who, yes)`: Antigravity started or stopped showing a permission question (src/cli/asking).
export function createLinks({ root, handle, settled = () => {}, asks = () => {}, every = 250, patience = 10_000, log = () => {} }) {
  const open = new Map(); // folder -> whoever BuildSpace opened that terminal for
  // The AI can write in this folder, so it could swap it for a link to somewhere else.
  const same = (dir, who) => { try { const i = lstatSync(dir); return i.isDirectory() && i.ino === who.ino; } catch { return false; } };
  let timer = null;
  // Folders left behind by a crash belong to terminals that no longer exist.
  rmSync(root, { recursive: true, force: true });

  async function answer(dir, who, id) {
    const file = path.join(dir, 'ask-' + id + '.json');
    let request = null;
    try { request = readRequest(file); } catch { /* unreadable counts as invalid */ }
    // A request that can't be removed would be carried out again and again.
    try { rmSync(file, { force: true, recursive: true }); } catch (error) { log('could not clear a request: ' + error.message); }
    let result;
    try {
      result = { ok: true, text: request ? await handle(who.identity, request, id) : null };
      if (!request) result = { ok: false, text: 'BuildSpace did not understand that. Run: buildspace help' };
    } catch (error) {
      result = { ok: false, text: String(error?.message ?? error) };
    }
    if (!open.has(dir)) return; // the terminal closed meanwhile
    try {
      if (!same(dir, who)) throw new Error('its folder was replaced');
      // A name nobody could prepare, and never through something that is already there.
      const draft = path.join(dir, 'draft-' + randomUUID() + '.json');
      writeFileSync(draft, JSON.stringify(result), { flag: 'wx' });
      renameSync(draft, path.join(dir, 'answer-' + id + '.json'));
      who.sent.set(id, Date.now());
    } catch (error) {
      log('could not answer a terminal: ' + error.message);
      settled(who.identity, id, false);
    }
  }

  function look() {
    for (const [dir, who] of open) {
      let names = [];
      if (!same(dir, who)) continue;
      try { names = readdirSync(dir); } catch { continue; }
      const asking = names.includes('asking');
      if (asking !== who.asking) asks(who.identity, who.asking = asking);
      for (const [id, at] of who.sent) {
        const taken = !names.includes('answer-' + id + '.json');
        if (!taken && Date.now() - at < patience) continue;
        who.sent.delete(id);
        if (!taken) try { rmSync(path.join(dir, 'answer-' + id + '.json'), { force: true, recursive: true }); } catch { /* it stays until the terminal closes */ }
        settled(who.identity, id, taken);
      }
      for (const name of names) {
        const id = ASK.exec(name)?.[1];
        if (!id || who.busy.has(id)) continue;
        who.busy.add(id);
        answer(dir, who, id).catch(error => log('a request failed: ' + error.message)).finally(() => { if (!existsSync(path.join(dir, name))) who.busy.delete(id); });
      }
    }
  }

  return {
    // → the folder to hand to one terminal
    add(identity) {
      const dir = path.join(root, randomUUID());
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      open.set(dir, { identity, busy: new Set(), sent: new Map(), asking: false, ino: lstatSync(dir).ino });
      timer ??= setInterval(look, every);
      timer.unref?.();
      return dir;
    },
    remove(dir) {
      open.delete(dir);
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      if (!open.size) { clearInterval(timer); timer = null; }
    },
    close() {
      for (const dir of [...open.keys()]) this.remove(dir);
    },
  };
}
