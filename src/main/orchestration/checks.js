import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { managedEnv } from '../adapters/stdio.js';
import { forceStop, isWindows, testCommand } from '../platform.js';

// The user's saved commands run code that agents wrote, with this account's own
// access. They get no API keys and nothing that points at BuildSpace's data.
const EXTRA = /^(systemdrive|windir|os|program(files|data|w6432)|programfiles\(x86\)|common.*files.*|number_of_processors|processor_.*|homedrive|homepath|public|username|user|logname|java_home|gopath|cargo_home|rustup_home|dotnet_root|nvm_.*|volta_home|pnpm_home)$/i;
export function checkEnv(base = process.env) {
  const env = managedEnv(base);
  for (const name of Object.keys(env)) if (/^buddy_/i.test(name)) delete env[name];
  for (const [name, value] of Object.entries(base)) if (EXTRA.test(name)) env[name] = value;
  return { ...env, CI: '1' };
}

export const parseCommands = text => String(text ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);

function runOne(command, cwd, limit, keep, signal) {
  return new Promise(resolve => {
    const { file, args, options } = testCommand(command);
    const child = spawn(file, args, { cwd, env: checkEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...options });
    let late = false, done = false;
    const finish = code => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, late });
    };
    const stop = () => {
      late = true;
      Promise.resolve(child.pid && forceStop(isWindows() ? child.pid : -child.pid)).catch(() => {}).finally(() => setTimeout(() => finish(null), 500));
    };
    const timer = setTimeout(stop, limit);
    signal?.addEventListener('abort', stop, { once: true });
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', keep);
    }
    child.once('error', error => { keep(error.message); finish(null); });
    // A leftover background process may hold the output open. Don't wait for it.
    child.once('exit', code => setTimeout(() => finish(code), 300));
    child.once('close', finish);
  });
}

// Runs the commands in order and stops at the first failure.
export async function runChecks(commands, cwd, minutes, signal = null) {
  const started = Date.now();
  let output = '';
  const keep = chunk => { output = (output + chunk).slice(-24000); };
  for (const command of commands) {
    keep('> ' + command + '\n');
    const left = minutes * 60000 - (Date.now() - started);
    const { code, late } = left > 0 && !signal?.aborted ? await runOne(command, cwd, left, keep, signal) : { code: null, late: true };
    if (code !== 0) {
      const [program] = command.split(/\s/);
      if (code !== null && isWindows() && !/[\\/]/.test(program) && ['', '.bat', '.cmd', '.exe'].some(end => existsSync(path.join(cwd, program + end)))) {
        keep('\nTo run a script from the project folder, write .\\' + program);
      }
      keep(signal?.aborted ? '\nStopped.' : late ? '\nStopped after ' + minutes + ' minutes.' : '\nEnded with code ' + code + '.');
      return { status: late || code === null ? 'error' : 'failed', output: output.slice(-12000), duration: Date.now() - started };
    }
  }
  return { status: 'passed', output: output.slice(-12000), duration: Date.now() - started };
}
