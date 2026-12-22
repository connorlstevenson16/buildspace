import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import { managedPrograms, trustedSearch } from '../platform.js';

// Managed launches are separate from ordinary shells. Inherit neither billing
// overrides nor parent session, development, proxy or runtime injection flags.
export function managedEnv(base = process.env) {
  return { ...Object.fromEntries(Object.entries(base).filter(([name]) =>
    /^(path|pathext|systemroot|comspec|temp|tmp|tmpdir|home|userprofile|localappdata|appdata|shell|lang|lc_all|buddy_data_dir)$/i.test(name))), ...trustedSearch() };
}

export async function executable(name) {
  for (const file of managedPrograms(name, process.env.PATH ?? '')) {
    if (await stat(file).then(s => s.isFile(), () => false)) return file;
  }
  return null;
}

export async function readCli(file, args, cwd) {
  try {
    const { stdout } = await promisify(execFile)(file, args, {
      cwd, env: managedEnv(), windowsHide: true, timeout: 15000, maxBuffer: 128 * 1024,
    });
    return stdout.trim();
  } catch {
    throw new Error('Provider check failed.');
  }
}

// One process per owned conversation. Never log
// protocol frames or stderr. Neither raw data nor child handles go to the UI.
export function stdio(file, args, cwd, receive, ended) {
  const child = spawn(file, args, { cwd, env: managedEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let buffer = '';
  let closed = false;
  function finish(code) {
    if (closed) return;
    closed = true;
    child.stdin.destroy();
    child.stdout.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    ended(code);
  }
  child.on('error', () => finish(null));
  child.stdin.on('error', () => finish(null));
  child.stdout.on('error', () => finish(null));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    if (closed) return;
    buffer += chunk;
    if (buffer.length > 8 * 1024 * 1024) return finish(null);
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (closed || !line.trim()) continue;
      try { receive(JSON.parse(line)); }
      catch { finish(null); return; }
    }
  });
  child.once('exit', () => {
    // A descendant can inherit the output pipe. Never wait forever for its EOF.
    if (!closed) setTimeout(() => finish(null), 2000).unref();
  });
  child.once('close', code => finish(buffer.trim() ? null : code));
  return {
    write(value) {
      if (closed || !child.stdin.writable) throw new Error('Provider disconnected.');
      child.stdin.write(JSON.stringify(value) + '\n');
    },
    end(input) { child.stdin.end(input); },
    close() {
      if (closed) return;
      child.stdin.end();
      if (!closed) setTimeout(() => finish(null), 2000).unref();
    },
    abort: () => finish(null),
  };
}
