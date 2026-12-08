// BuildSpace makes no outbound network calls (CLAUDE.md, "Security"). This test keeps it that way:
// it fails if the app's own code starts using anything that can open a connection.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'vendor') out.push(...sourceFiles(p)); // vendor = xterm and Monaco, copied from npm
    } else if (/\.(js|cjs|mjs|html)$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

const FORBIDDEN = [
  [/from\s+['"](node:)?(http|https|http2|net|tls|dgram|dns)['"]/, 'imports a Node network module'],
  [/require\(\s*['"](node:)?(http|https|http2|net|tls|dgram|dns)['"]\s*\)/, 'requires a Node network module'],
  [/\bfetch\s*\(/, 'calls fetch()'],
  [/\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b/, 'uses a browser network API'],
  [/\bautoUpdater\b|\bcrashReporter\b/, 'uses Electron auto-update or crash reporting'],
  [/\bnet\.(request|fetch)\b/, 'uses Electron net'],
  [/\.listen\s*\(/, 'opens a listening socket'],
];

test('the app has no code that can open a network connection', () => {
  const problems = [];
  for (const file of sourceFiles(path.join(root, 'src'))) {
    // Comments may talk about the network; code may not use it.
    const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const [re, what] of FORBIDDEN) {
      if (re.test(code)) problems.push(`${path.relative(root, file)} ${what}`);
    }
  }
  assert.deepEqual(problems, []);
});

test('the app turns off Chromium background networking and name lookups', () => {
  const main = readFileSync(path.join(root, 'src', 'main', 'main.js'), 'utf8');
  for (const sw of ['no-proxy-server', 'host-resolver-rules', 'disable-background-networking', 'disable-component-update']) {
    assert.ok(main.includes(`appendSwitch('${sw}'`), `missing switch ${sw}`);
  }
});

test('the page may only load the app’s own files', () => {
  const html = readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /default-src 'none'/);
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /https?:\/\/(?!www\.w3\.org)/);
});
