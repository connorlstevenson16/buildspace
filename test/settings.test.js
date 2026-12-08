import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/main/db.js';
import { DEFAULTS, readSettings, writeSetting, validateSetting } from '../src/main/settings.js';
import { isTuckedAway, visibleProjects } from '../src/shared/visibility.js';

test('defaults when nothing is stored', () => {
  assert.deepEqual(readSettings(openDb(':memory:')), { ...DEFAULTS });
});

test('valid values are saved and read back', () => {
  const db = openDb(':memory:');
  assert.equal(writeSetting(db, 'alerts.when', 'always').ok, true);
  assert.equal(writeSetting(db, 'alerts.sound', false).ok, true);
  const s = readSettings(db);
  assert.equal(s['alerts.when'], 'always');
  assert.equal(s['alerts.sound'], false);
});

test('unknown keys and bad values are rejected', () => {
  const db = openDb(':memory:');
  assert.equal(writeSetting(db, 'window.bounds', { x: 1 }).ok, false); // not a user setting
  assert.equal(writeSetting(db, '__proto__', true).ok, false);
  assert.equal(writeSetting(db, 'alerts.when', 'sometimes').ok, false);
  assert.equal(writeSetting(db, 'alerts.sound', 'yes').ok, false);
  assert.equal(validateSetting('lists.showFinished', 1).ok, false);
  assert.deepEqual(readSettings(db), { ...DEFAULTS });
});

test('a corrupt stored value falls back to the default', () => {
  const db = openDb(':memory:');
  db.putSetting('user.alerts.when', 'nonsense');
  assert.equal(readSettings(db)['alerts.when'], 'background');
});

test('what gets tucked away', () => {
  assert.equal(isTuckedAway({ rawState: 'stopped' }), true);
  assert.equal(isTuckedAway({ rawState: 'done', reviewed: true }), true);
  assert.equal(isTuckedAway({ rawState: 'done', reviewed: false }), false); // still needs you
  assert.equal(isTuckedAway({ rawState: 'failed' }), false);
  assert.equal(isTuckedAway({ rawState: 'working' }), false);
  assert.equal(isTuckedAway({ rawState: null }), false); // interactive sessions
});

test('visibleProjects counts what it hides', () => {
  const projects = [{ id: 1, sessions: [{ rawState: 'stopped' }, { rawState: 'working' }, { rawState: 'done', reviewed: true }] }];
  const hidden = visibleProjects(projects, false)[0];
  assert.equal(hidden.sessions.length, 1);
  assert.equal(hidden.hiddenCount, 2);
  const shown = visibleProjects(projects, true)[0];
  assert.equal(shown.sessions.length, 3);
  assert.equal(shown.hiddenCount, 0);
});
