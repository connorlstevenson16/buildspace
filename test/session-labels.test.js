import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionStatus, sessionLine, terminalAction } from '../src/shared/session-labels.js';
import { describe, sessionStates } from '../src/main/notify.js';

for (const [tool, name] of [['claude-code', 'Claude Code'], ['codex', 'Codex'], ['antigravity', 'Antigravity']]) {
  test(name + ' uses the same status on screen and in notification text', () => {
    for (const [props, label] of [
      [{ appState: 'working' }, 'Working'],
      [{ appState: 'needs-you', rawState: 'done' }, 'Ready for review'],
      [{ appState: 'needs-you', waitingFor: 'permission prompt' }, 'Needs permission'],
      [{ appState: 'needs-you', waitingFor: 'your answer' }, 'Needs an answer'],
      [{ appState: 'done', rawState: 'done', reviewed: true }, 'Reviewed'],
      [{ appState: 'stopped', interrupted: true }, 'Interrupted'],
      [{ appState: 'failed' }, 'Failed'],
      [{ appState: 'unknown' }, 'Status unknown'],
    ]) {
      const s = { ...props, tool, key: 'k', name: 'Test' };
      assert.equal(sessionStatus(s), label);
      assert.equal(sessionLine(s), name + ' · ' + label);
      const states = sessionStates({ projects: [{ name: 'Demo', sessions: [s] }] });
      assert.equal(describe(states.get('k')).body, sessionLine(s));
    }
  });
}
test('terminal actions reflect open tabs, reconnect support and approval prompts', () => {
  const s = { capabilities: { resume: true } };
  assert.equal(terminalAction(s, false), 'Resume session');
  assert.equal(terminalAction(s, true), 'Go to terminal');
  assert.equal(terminalAction({ capabilities: { attach: true } }, false), 'Open terminal');
  assert.equal(terminalAction({ ...s, waitingFor: 'permission prompt' }, true), 'Review in terminal');
});
