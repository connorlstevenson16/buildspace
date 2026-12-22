// Private lines between BuildSpace and the terminals it opened. Each terminal gets
// its own folder, and the folder decides who is asking: a request can't name another
// agent. Plain files only. No server, port or pipe that anything else could reach.
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const LIMIT = 32 * 1024;
const ASK = /^ask-([0-9a-f-]{36})\.json$/;
const commands = ['brief', 'updates', 'team', 'changes', 'start', 'hook'];

// → { command, args } or null. Only the known commands and short text get through.
export function parseRequest(raw) {
  let body;
  try { body = JSON.parse(raw); } catch { return null; }
  if (!body || !commands.includes(body.command)) return null;
  const args = {};
  for (const key of ['name', 'with', 'task']) {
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

export function createLinks({ root, handle, every = 250, log = () => {} }) {
  const open = new Map(); // folder -> whoever BuildSpace opened that terminal for
  let timer = null;
  // Folders left behind by a crash belong to terminals that no longer exist.
  rmSync(root, { recursive: true, force: true });

  async function answer(dir, who, id) {
    const file = path.join(dir, 'ask-' + id + '.json');
    let request = null;
    try { request = readRequest(file); } catch { /* unreadable counts as invalid */ }
    rmSync(file, { force: true, recursive: true });
    let result;
    try {
      result = { ok: true, text: request ? await handle(who, request) : null };
      if (!request) result = { ok: false, text: 'BuildSpace did not understand that. Run: buildspace help' };
    } catch (error) {
      result = { ok: false, text: String(error?.message ?? error) };
    }
    if (!open.has(dir)) return; // the terminal closed meanwhile
    try {
      const draft = path.join(dir, 'draft-' + id + '.json');
      writeFileSync(draft, JSON.stringify(result));
      renameSync(draft, path.join(dir, 'answer-' + id + '.json'));
    } catch (error) { log('could not answer a terminal: ' + error.message); }
  }

  function look() {
    for (const [dir, who] of open) {
      let names = [];
      try { names = readdirSync(dir); } catch { continue; }
      for (const name of names) {
        const id = ASK.exec(name)?.[1];
        if (!id || who.busy.has(id)) continue;
        who.busy.add(id);
        answer(dir, who.identity, id).finally(() => who.busy.delete(id));
      }
    }
  }

  return {
    // → the folder to hand to one terminal
    add(identity) {
      const dir = path.join(root, randomUUID());
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      open.set(dir, { identity, busy: new Set() });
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
