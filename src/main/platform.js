// Everything that differs between Windows and macOS, in one place. No Electron in here, so it can
// be tested with plain Node. Every function takes the platform as an argument (default: this PC),
// so the Mac branches are tested on Windows and the other way round.
// The Mac branches were written on Windows: see STATUS.md for what still needs a run on a real Mac.
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const here = process.platform;
export const isWindows = (platform = here) => platform === 'win32';

// Windows and (by default) macOS treat "File.txt" and "file.txt" as the same file.
export const caseInsensitiveFs = (platform = here) => platform === 'win32' || platform === 'darwin';

const windowsPowerShell = (env) => path.win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Your own shell on a Mac (zsh unless you changed it).
function loginShell(env, platform) {
  const sh = env.SHELL;
  if (typeof sh === 'string' && sh.startsWith('/')) return sh;
  return platform === 'darwin' ? '/bin/zsh' : '/bin/sh';
}

// "New terminal": Windows PowerShell (every Windows 11 PC has it), or your login shell on a Mac.
// → { file, args, env, label }
export function shellSpec({ platform = here, env = process.env } = {}) {
  if (isWindows(platform)) return { file: windowsPowerShell(env), args: ['-NoLogo'], env, label: 'PowerShell' };
  const file = loginShell(env, platform);
  // A Mac app opened from the Dock has no language set, which garbles non-English text in a terminal.
  const withLang = env.LANG || env.LC_ALL ? env : { ...env, LANG: 'en_US.UTF-8' };
  // -l: a login shell, like Terminal.app opens, so your usual PATH and settings are loaded.
  return { file, args: ['-l'], env: withLang, label: path.posix.basename(file) };
}

// How to ask where a program is: → { file, args }
export function locateCommand(name, platform = here) {
  return isWindows(platform) ? { file: 'where', args: [name] } : { file: 'which', args: ['-a', name] };
}

// The answer to locateCommand → { exe, script }. On Windows `exe` must be a real .exe (node-pty
// can't start the .cmd wrapper an npm install leaves; that is reported as `script`). On a Mac any
// file on the PATH can be started, so the first one is `exe` and there is never a `script`.
export function pickProgram(text, platform = here) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (isWindows(platform)) {
    return {
      exe: lines.find((l) => /\.exe$/i.test(l)) ?? null,
      script: lines.find((l) => /\.(cmd|bat|ps1)$/i.test(l)) ?? null,
    };
  }
  return { exe: lines.find((l) => l.startsWith('/')) ?? null, script: null };
}

// One command that prints "<pid> <parent pid>" per line for the given process ids. → { file, args }
export function parentLookupCommand(pids, platform = here) {
  if (isWindows(platform)) {
    const filter = pids.map((p) => `ProcessId=${p}`).join(' OR ');
    const cmd = `Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }`;
    return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', cmd] };
  }
  // Two separate -o: on a Mac, everything after "pid=" in one -o would be read as a column title.
  return { file: 'ps', args: ['-o', 'pid=', '-o', 'ppid=', '-p', pids.join(',')] };
}

// Every running process, one per line: "<pid>\t<parent pid>\t<start>\t<command line>". The command line
// is only printed for programs whose name starts with "codex" or "agy" (nothing else is needed, and
// other programs' command lines can hold private things). Windows gives the start as Unix ms; a Mac's
// ps gives the time since it started ("[[dd-]hh:]mm:ss"), so parseProcessList needs `now`.
// Used by codex-procs.js and antigravity-procs.js. → { file, args }
export function processListCommand(platform = here) {
  if (isWindows(platform)) {
    const cmd = "Get-CimInstance Win32_Process | ForEach-Object { $c = if ($_.Name -like 'codex*' -or $_.Name -like 'agy*') { $_.CommandLine } else { '' }; $t = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }; \"$($_.ProcessId)`t$($_.ParentProcessId)`t$t`t$c\" }";
    return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', cmd] };
  }
  return { file: 'ps', args: ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'etime=', '-o', 'command='] };
}

// → [{ pid, ppid, startMs, cmd }]. cmd is '' for anything that isn't a codex or agy program.
export function parseProcessList(stdout, { platform = here, now = Date.now() } = {}) {
  const out = [];
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    if (isWindows(platform)) {
      const m = /^(\d+)\t(\d+)\t(\d+)(?:\t(.*))?$/.exec(line.replace(/\r$/, ''));
      if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), startMs: Number(m[3]) || null, cmd: (m[4] ?? '').trim() });
      continue;
    }
    const m = /^\s*(\d+)\s+(\d+)\s+([\d:-]+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const elapsed = elapsedMs(m[3]);
    const cmd = m[4].trim();
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), startMs: elapsed == null ? null : now - elapsed, cmd: /^(codex|agy)/i.test(programName(cmd)) ? cmd : '' });
  }
  return out;
}

// ps's etime: "mm:ss", "hh:mm:ss" or "dd-hh:mm:ss" → ms
function elapsedMs(text) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text);
  if (!m) return null;
  const [d, h, min, s] = [m[1], m[2], m[3], m[4]].map((x) => Number(x ?? 0));
  return (((d * 24 + h) * 60 + min) * 60 + s) * 1000;
}

// The program a command line starts, without folder or .exe: '"C:\x\codex.exe" resume' → 'codex'.
export function programName(cmd) {
  const s = String(cmd ?? '').trim();
  const first = s.startsWith('"') ? s.slice(1, s.indexOf('"', 1) > 0 ? s.indexOf('"', 1) : undefined) : s.split(/\s+/)[0];
  return first.split(/[\\/]/).pop().replace(/\.exe$/i, '');
}

// A command typed into a fresh shell, as if you typed it yourself: PowerShell on Windows, your login
// shell on a Mac. The shell exits when the command does. `words` must already be safe to type
// (no quotes or spaces): callers only pass fixed words, checked ids, or known resume flags. → { file, args, env }
const SAFE_COMMAND_FLAGS = new Set(['--resume', '--conversation']);
export function shellCommandSpec(words, { platform = here, env = process.env } = {}) {
  if (!words.every((w) => SAFE_COMMAND_FLAGS.has(w) || /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(w))) throw new Error('Unsafe command word.');
  const line = words.join(' ');
  const sh = shellSpec({ platform, env });
  if (isWindows(platform)) return { file: sh.file, args: ['-NoLogo', '-Command', line], env: sh.env };
  return { file: sh.file, args: ['-l', '-c', line], env: sh.env };
}

// One of the user's saved test commands, exactly as they typed it. On a Mac it gets its own
// process group, so stopping it also stops whatever it started.
export function testCommand(command, { platform = here, env = process.env } = {}) {
  if (isWindows(platform)) {
    return { file: env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', '"' + command + '"'], options: { windowsVerbatimArguments: true } };
  }
  return { file: '/bin/sh', args: ['-c', command], options: { detached: true } };
}

// Windows looks for programs in the current folder before anywhere else, so a
// file written there could pose as git or npm. Its mere presence turns that off.
// The value marks it as ours: your own terminals keep Windows' normal behaviour.
export const PROGRAM_SEARCH = 'NoDefaultCurrentDirectoryInExePath';
export const trustedSearch = (platform = here) => isWindows(platform) ? { [PROGRAM_SEARCH]: 'buildspace' } : {};

// Ends a process that ignored a polite request. Resolves when the attempt was made (not when it's gone).
export function forceStop(pid, { platform = here, run = execFile, kill = process.kill.bind(process), wait = 1500 } = {}) {
  if (isWindows(platform)) {
    return new Promise((resolve) => run('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve()));
  }
  const signal = (name) => {
    try {
      kill(pid, name);
      return true;
    } catch {
      return false; // already gone
    }
  };
  if (!signal('SIGTERM')) return Promise.resolve();
  return new Promise((resolve) => setTimeout(() => {
    signal('SIGKILL');
    resolve();
  }, wait));
}

// ---- PATH ----
// Windows: programs installed while the app is open aren't on its PATH; the registry has the fresh one.
// Mac: an app opened from the Dock or Spotlight only gets a bare system PATH (no Homebrew, no
// ~/.local/bin), so the real one is read from your login shell, at start and again on each re-check.
export const PATH_MARK = '__BUILDSPACE_PATH__';
export function pathCommand({ platform = here, env = process.env } = {}) {
  if (isWindows(platform)) {
    const cmd = "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')";
    return { file: windowsPowerShell(env), args: ['-NoProfile', '-NonInteractive', '-Command', cmd] };
  }
  // -i -l: read the same startup files a terminal window does. printenv works in every shell (fish
  // included); the marker lines keep anything those files print out of the answer.
  return { file: loginShell(env, platform), args: ['-ilc', `echo ${PATH_MARK}; printenv PATH; echo ${PATH_MARK}`] };
}

export function parsePathOutput(stdout, platform = here) {
  const text = String(stdout ?? '');
  if (isWindows(platform)) {
    const out = text.trim();
    return out.replace(/;/g, '') ? out : null;
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const start = lines.indexOf(PATH_MARK);
  const end = lines.indexOf(PATH_MARK, start + 1);
  if (start < 0 || end < 0) return null;
  const found = lines.slice(start + 1, end).filter(Boolean).pop() ?? '';
  return found.replace(/:/g, '') ? found : null;
}

// The fresh PATH first, then anything this process had that isn't in it. No duplicates.
export function mergePath(fresh, current, platform = here) {
  const sep = isWindows(platform) ? ';' : ':';
  const seen = new Set();
  const out = [];
  for (const part of `${fresh ?? ''}${sep}${current ?? ''}`.split(sep)) {
    const p = part.trim();
    const bare = p.replace(/[\\/]+$/, '');
    const k = isWindows(platform) ? bare.toLowerCase() : bare;
    if (!p || seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out.join(sep);
}

// ---- The menu bar ----
// Windows: no menu of our own (the bar is hidden). A Mac needs one: Cmd+C, Cmd+V, Cmd+Q, Cmd+W and
// Cmd+H only work as menu items. Deliberately no Reload or developer tools (a reload would drop
// every terminal's screen) and no Help links. → a template for Electron's Menu, or null.
export function appMenuTemplate(appName, platform = here) {
  if (platform !== 'darwin') return null;
  return [
    {
      label: appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'togglefullscreen' }, { type: 'separator' }, { role: 'close' }],
    },
  ];
}

// ---- "Pop out" on a Mac ----
// Terminal.app can't be handed a command directly, but it runs a ".command" file opened with it.
// This is that file's text. Every value is single-quoted so a folder name can't be read as code.
const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
export function popoutScript(spec) {
  return [
    '#!/bin/sh',
    '# Made by BuildSpace for "Pop out". Safe to delete.',
    // The same rule as inside the app: never let a stray key switch a session to API billing.
    'unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN',
    `cd ${shQuote(spec.cwd)} || exit 1`,
    `exec ${[spec.file, ...spec.args].map(shQuote).join(' ')}`,
    '',
  ].join('\n');
}

// Resolve only absolute PATH entries, never the open project's current directory.
// The npm Windows launcher is a shell script. Use its packaged native binary
// directly so prompts never cross a shell and the app owns the actual process.
export function managedPrograms(name, search, platform = here, arch = process.arch) {
  if (!['claude', 'codex', 'agy'].includes(name)) return [];
  const win = isWindows(platform);
  const paths = win ? path.win32 : path.posix;
  return search.split(paths.delimiter).filter(dir => paths.isAbsolute(dir)).flatMap(dir => {
    const programs = [paths.join(dir, name + (win ? '.exe' : ''))];
    if (win && name === 'codex' && ['arm64', 'x64'].includes(arch)) {
      const triple = (arch === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc';
      programs.push(paths.join(dir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai',
        'codex-win32-' + arch, 'vendor', triple, 'bin', 'codex.exe'));
    }
    return programs;
  });
}

// A terminal with an AI already started in it. When the AI exits you are left in your ordinary
// shell, like after typing its name yourself. `words` are fixed text from crew-terminals.js, never
// anything a person or an AI wrote. → { file, args, env }
export function aiTerminalSpec(words, { platform = here, env = process.env } = {}) {
  // { env: 'NAME' } passes a variable's value as one word, for text a command line can't hold safely.
  const safe = (w) => (typeof w === 'string' ? /^[A-Za-z0-9 _.,:=-]+$/.test(w) : /^[A-Z][A-Z_]*$/.test(w?.env ?? '') && !!env[w.env]);
  if (!words.length || !words.every(safe)) throw new Error('Unsafe command word.');
  const line = words.map((w) => (w.env ? (isWindows(platform) ? '$env:' + w.env : `"$${w.env}"`) : /^[A-Za-z0-9_.-]+$/.test(w) ? w : `'${w}'`)).join(' ');
  const sh = shellSpec({ platform, env });
  if (isWindows(platform)) return { file: sh.file, args: ['-NoLogo', '-NoExit', '-Command', line], env: sh.env };
  return { file: sh.file, args: ['-l', '-i', '-c', `${line}; exec '${sh.file.replaceAll("'", "'\\''")}' -l`], env: sh.env };
}

// One of BuildSpace's own small scripts, for a setting that takes a whole command line (`cmd /c` or `sh -c` runs it).
export const scriptCommand = (dir, name, platform = here) => (isWindows(platform) ? `"${path.win32.join(dir, name + '.cmd')}"` : '/bin/sh ' + shQuote(path.posix.join(dir, name)));

// Puts a folder first on the PATH, whatever this system calls the variable.
export function withProgramFolder(env, dir, platform = here) {
  const name = Object.keys(env).find((k) => (isWindows(platform) ? k.toUpperCase() === 'PATH' : k === 'PATH')) ?? 'PATH';
  return { ...env, [name]: dir + (isWindows(platform) ? ';' : ':') + (env[name] ?? '') };
}

// One fixed command in the background, for asking an AI program something. Same safe words as above.
export function aiCommandSpec(words, { platform = here, env = process.env } = {}) {
  const spec = aiTerminalSpec(words, { platform, env });
  if (isWindows(platform)) return { ...spec, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', spec.args.at(-1) + '; exit $LASTEXITCODE'] };
  return { ...spec, args: ['-l', '-c', spec.args.at(-1).split('; exec ')[0]] };
}

// Memory a new program could use, in bytes, or null when unknown. A Mac counts files it only keeps
// for speed as used, so its own percentage is asked for instead.
export async function availableMemory({ platform = here, free = os.freemem, total = os.totalmem, run = execFile } = {}) {
  if (platform !== 'darwin') return free();
  return new Promise((resolve) => {
    run('/usr/bin/memory_pressure', ['-Q'], { timeout: 4000 }, (error, stdout) => {
      const percent = /free percentage:\s*(\d{1,3})%/i.exec(String(stdout ?? ''))?.[1];
      resolve(error || percent === undefined ? null : (total() * Math.min(100, +percent)) / 100);
    });
  });
}
