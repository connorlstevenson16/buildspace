import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveInside, listDir, readFile, statFile, writeFile, isBinary, isUtf8, MAX_FILE_BYTES } from '../src/main/files.js';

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

// ---------- saving from the editor ----------
const seen = async (rel) => {
  const r = await readFile(root, rel);
  return { size: r.size, mtimeMs: r.mtimeMs };
};

test('writeFile saves an existing text file and reports its new size and time', async () => {
  writeFileSync(path.join(root, 'src', 'edit.js'), 'let a = 1;\n');
  const r = await writeFile(root, 'src/edit.js', 'let a = 2;\r\n', await seen('src/edit.js'));
  assert.equal(r.ok, true);
  assert.equal(readFileSync(path.join(root, 'src', 'edit.js'), 'utf8'), 'let a = 2;\r\n', 'text is written exactly, line endings included');
  assert.deepEqual({ size: r.size, mtimeMs: r.mtimeMs }, await seen('src/edit.js'));
});

test('writeFile keeps a byte-order mark the file already had', async () => {
  const file = path.join(root, 'bom.txt');
  writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('old')]));
  assert.equal((await writeFile(root, 'bom.txt', 'new', await seen('bom.txt'))).ok, true);
  assert.deepEqual([...readFileSync(file)], [0xef, 0xbb, 0xbf, ...Buffer.from('new')]);
});

test('writeFile never writes outside the project', async () => {
  const secret = path.join(outside, 'keys.txt');
  for (const rel of ['../secret/keys.txt', 'src/../../secret/keys.txt', secret, 'escape/keys.txt', 'C:secret', '\\\\server\\share\\x', 'a\0b']) {
    const r = await writeFile(root, rel, 'hacked', null, { force: true });
    assert.equal(r.ok, false, `refused: ${JSON.stringify(rel)}`);
  }
  assert.equal(readFileSync(secret, 'utf8'), 'top secret');
});

test('writeFile never creates files or folders', async () => {
  assert.equal((await writeFile(root, 'brand-new.txt', 'x', null, { force: true })).ok, false);
  assert.equal(existsSync(path.join(root, 'brand-new.txt')), false);
  assert.equal((await writeFile(root, 'src', 'x', null, { force: true })).ok, false, 'a folder is not a file');
});

test('writeFile refuses anything inside .git, in any letter case', async () => {
  mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true });
  writeFileSync(path.join(root, '.git', 'config'), '[core]\n');
  writeFileSync(path.join(root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n');
  for (const rel of ['.git/config', '.GIT/config', '.git/hooks/pre-commit', 'src/../.git/config']) {
    assert.equal((await writeFile(root, rel, 'evil', null, { force: true })).ok, false, rel);
  }
  assert.equal(readFileSync(path.join(root, '.git', 'config'), 'utf8'), '[core]\n');
  assert.equal(readFileSync(path.join(root, '.git', 'hooks', 'pre-commit'), 'utf8'), '#!/bin/sh\n');
});

test('writeFile stops when the file changed on disk, unless forced', async () => {
  const file = path.join(root, 'src', 'race.js');
  writeFileSync(file, 'mine');
  const before = await seen('src/race.js');
  writeFileSync(file, 'the agent changed this'); // someone else saves in between
  const r = await writeFile(root, 'src/race.js', 'my edit', before);
  assert.equal(r.ok, false);
  assert.equal(r.conflict, true);
  assert.equal(readFileSync(file, 'utf8'), 'the agent changed this', 'nothing was overwritten');
  assert.equal((await writeFile(root, 'src/race.js', 'my edit', null)).conflict, true, 'no "last seen" info counts as changed');
  assert.equal((await writeFile(root, 'src/race.js', 'my edit', before, { force: true })).ok, true);
  assert.equal(readFileSync(file, 'utf8'), 'my edit');
});

test('writeFile refuses binary files, other encodings, oversized text and non-text input', async () => {
  const latin1 = path.join(root, 'latin1.txt');
  writeFileSync(latin1, Buffer.from([0x63, 0x61, 0x66, 0xe9])); // "café" in Latin-1: not valid UTF-8
  assert.equal((await readFile(root, 'latin1.txt')).editable, false);
  assert.equal((await readFile(root, 'src/b.js')).editable, true);
  assert.equal((await writeFile(root, 'latin1.txt', 'x', null, { force: true })).ok, false);
  assert.deepEqual([...readFileSync(latin1)], [0x63, 0x61, 0x66, 0xe9]);
  assert.equal((await writeFile(root, 'logo.png', 'x', null, { force: true })).ok, false);
  assert.equal((await writeFile(root, 'big.log', 'x', null, { force: true })).ok, false);
  assert.equal((await writeFile(root, 'src/b.js', 'x'.repeat(MAX_FILE_BYTES + 1), null, { force: true })).ok, false);
  assert.equal((await writeFile(root, 'src/b.js', { not: 'text' }, null, { force: true })).ok, false);
  assert.equal(readFileSync(path.join(root, 'src', 'b.js'), 'utf8'), 'export const b = 2;\n');
  assert.equal(isUtf8(Buffer.from('héllo ✓')), true);
});
