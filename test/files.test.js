import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveInside, listDir, readFile, statFile, isBinary, MAX_FILE_BYTES } from '../src/main/files.js';

let tmp, root, outside;
before(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'bs-files-'));
  root = path.join(tmp, 'proj');
  outside = path.join(tmp, 'secret');
  mkdirSync(path.join(root, 'src', 'deep'), { recursive: true });
  mkdirSync(path.join(root, '.git'));
  mkdirSync(path.join(root, 'node_modules', 'x'), { recursive: true });
  mkdirSync(path.join(root, '.claude', 'worktrees', 'agent-1'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(root, 'README.md'), '﻿# Hi\n');
  writeFileSync(path.join(root, 'src', 'b.js'), 'export const b = 2;\n');
  writeFileSync(path.join(root, 'src', 'A.js'), 'export const a = 1;\n');
  writeFileSync(path.join(root, 'src', 'file10.txt'), 'ten');
  writeFileSync(path.join(root, 'src', 'file9.txt'), 'nine');
  writeFileSync(path.join(root, '.claude', 'settings.json'), '{}');
  writeFileSync(path.join(root, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]));
  writeFileSync(path.join(root, 'big.log'), Buffer.alloc(MAX_FILE_BYTES + 1, 97));
  writeFileSync(path.join(outside, 'keys.txt'), 'top secret');
  try {
    symlinkSync(outside, path.join(root, 'escape'), 'junction'); // junctions need no admin rights on Windows
  } catch {
    /* no link support: the escape test still checks ../ */
  }
});
after(() => rmSync(tmp, { recursive: true, force: true }));

test('resolveInside keeps paths inside the project', async () => {
  assert.ok(await resolveInside(root, 'src/A.js'));
  assert.ok(await resolveInside(root, ''));
  assert.equal(await resolveInside(root, '../secret/keys.txt'), null);
  assert.equal(await resolveInside(root, 'src/../../secret/keys.txt'), null);
  assert.equal(await resolveInside(root, path.join(outside, 'keys.txt')), null, 'absolute paths are refused');
  assert.equal(await resolveInside(root, 'C:secret'), null, 'drive-relative paths are refused');
  assert.equal(await resolveInside(root, '\\\\server\\share\\x'), null);
  assert.equal(await resolveInside(root, 'escape/keys.txt'), null, 'a link pointing outside is refused');
  assert.equal(await resolveInside(root, 'nope.txt'), null, 'missing files resolve to null');
  assert.equal(await resolveInside(root, 'a\0b'), null);
  assert.equal(await resolveInside(root, 42), null);
});

test('a sibling folder whose name starts the same is not inside', async () => {
  mkdirSync(path.join(tmp, 'proj-evil'), { recursive: true });
  writeFileSync(path.join(tmp, 'proj-evil', 'x.txt'), 'x');
  assert.equal(await resolveInside(root, '../proj-evil/x.txt'), null);
});

test('listDir: folders first, natural order, hides .git, node_modules and agent worktrees', async () => {
  const top = await listDir(root, '');
  assert.equal(top.ok, true);
  const names = top.entries.map((e) => e.name);
  assert.ok(!names.includes('.git') && !names.includes('node_modules'));
  assert.ok(!names.includes('escape'), 'links leading outside are not listed');
  assert.equal(top.entries[0].dir, true);
  const src = await listDir(root, 'src');
  assert.deepEqual(src.entries.map((e) => e.name), ['deep', 'A.js', 'b.js', 'file9.txt', 'file10.txt']);
  assert.equal(src.entries[1].path, 'src/A.js');
  const claude = await listDir(root, '.claude');
  assert.deepEqual(claude.entries.map((e) => e.name), ['settings.json'], 'worktrees folder is hidden');
  assert.equal((await listDir(root, '..')).ok, false);
});

test('readFile: text (BOM stripped), binary, too big, missing, outside', async () => {
  const r = await readFile(root, 'README.md');
  assert.equal(r.kind, 'text');
  assert.equal(r.text, '# Hi\n');
  assert.ok(r.mtimeMs > 0);
  assert.equal((await readFile(root, 'logo.png')).kind, 'binary');
  const big = await readFile(root, 'big.log');
  assert.equal(big.kind, 'too-big');
  assert.equal(big.text, undefined);
  assert.equal((await readFile(root, 'gone.txt')).ok, false);
  assert.equal((await readFile(root, '../secret/keys.txt')).ok, false);
  assert.equal((await readFile(root, 'src')).ok, false, 'folders are not files');
});

test('statFile and isBinary', async () => {
  assert.equal((await statFile(root, 'src/b.js')).size, 20);
  assert.equal(await statFile(root, 'src'), null);
  assert.equal(await statFile(root, '../secret/keys.txt'), null);
  assert.equal(isBinary(Buffer.from('plain text')), false);
  assert.equal(isBinary(Buffer.from([65, 0, 66])), true);
});
