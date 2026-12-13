# Final verification after all phases

Use throwaway Git repositories, scratch BUDDY_DATA_DIR and isolated CLI settings. Keep real projects, credentials and raw transcripts out of test artifacts. Record platform, versions and results here. Live model tests need separate authorization under the offline rule.

## Phase 1 - Codex signals

- [ ] Compare the running CLI daemon with a separate stdio server. Check whether the local proxy can observe an existing thread without starting, resuming or changing it.
- [ ] Test absent, disabled, untrusted, trusted and modified hooks. Verify monitoring still works without hooks and BuildSpace never grants trust or answers a prompt.
- [ ] Observe a real permission request. Test approval and denial separately, including denial without a post-tool event. Check one amber alert, terminal focus and prompt clearing.
- [ ] Ask a question requiring user input. Verify its wording and status differ from a permission request and clear after answering.
- [ ] Run a successful edit and command, a failure, and an interruption. Compare the activity timeline, last reply, review flag and notifications. Save only sanitized event shapes.
- [ ] Start and finish a helper. Check parent association and no extra top-level row.
- [ ] Run two sessions in one folder, then reconnect to one. Verify distinct identities, quiet turns, duplicate resume attempts and behavior with and without the daemon.
- [ ] Check merged sidebar rows, closed-tab and app-quit warnings, reopening during an update prompt and long-idle history.
- [ ] Repeat the protocol probe and live checks on a real Mac, including process matching and login shell behavior.

## Phase 2 - Shared sessions

- [ ] Compare Claude interactive, Claude background and Codex sessions in the same project. Check action availability as each starts, waits, finishes and stops.
- [ ] Test each CLI alone, both installed and neither installed. Interrupt one provider's monitoring, then restore it. Confirm the other stays usable and no stale controls remain.
- [ ] Verify that missing status data is neutral in the sidebar, tabs and constellation. Verify existing manual confirmation cards and review reset behavior.

## Phase 3 - Codex monitoring

- [ ] In an isolated Codex home merge the printed hook entries with an existing configuration. Check trust, command launch with spaces in paths, and removal on Windows and Mac. Check overhead on a tool-heavy turn.
- [ ] Compare actual session_id, turn_id and agent_id relationships across parent and helper events. Verify parallel approvals, denied requests, retries and stop hooks. Check alerts clear without duplicates or stale amber stars.
- [ ] Confirm the actual question tool name and corresponding result in a sanitized live rollout. Check that a new turn clears the previous reply. Exercise interruptions with and without a later completion event.
- [ ] Check active and finished helper moons, command outcomes, keyboard focus on Review in terminal, and a quiet turn with an unrelated daemon. Check large rollouts and a hook file over 64 KiB.
- [ ] Validate monitoring without hooks, with a malformed event, and after disabling hooks. Check that event files contain no command, prompt, output or raw agent ID.

## Phase 4 - Session UI

- [ ] Compare live Claude Code and Codex side by side, including a plain shell, hosted sessions, a resumed tab and a background agent. Check titles, tab colors, provider/status text and session rename after leaving the shell.
- [ ] Open actions from rows, planets and helper moons. Check keyboard navigation, Esc, permission review, review toggles and focusing an open tab without duplication.
- [ ] Click a real desktop notification from another project with unsaved edits. Check cancel, save and discard behavior. Verify the correct session opens.
- [ ] Check dense constellations, narrow and wide sidebar widths, long names and zoom with Details open, including on a real Mac.

## Phase 5 - Session operations

- [ ] Verify two rapid reconnect clicks, closing and reopening an ended view, and a missing project folder with each real provider. Repeat while a Codex update or trust prompt is visible.
- [ ] With a disposable clipboard value, check Copy & open terminal on Windows and Mac. Verify manual paste, multiline normalization, keyboard shortcut, clipboard denial and no automatic submission. Confirm no draft control appears for a permission prompt.
- [ ] Exercise Claude background Send with and without a visible tab. Check an intervening permission or exit, failed stop and background transfer at the tab limit.
- [ ] Test Cancel, Hide instead, Close tab and app quit with only resumed Codex tabs, with mixed tabs and with unsaved files. Compare with and without the daemon. Verify manual interrupt guidance and that the CLI receives no automatic input.

## Phase 6 - Independent Git workspaces

- [ ] In a disposable repo create two workspaces. Run Claude Code in one and Codex in the other, then switch tools. Verify session grouping, reopen, Files, changes and persistence across restart. Repeat with neither CLI installed.
- [ ] Check that open terminals, live sessions and unsaved edits prevent finishing. On Windows check for orphaned PowerShell processes after tab close and app quit. The scratch preview logged an AttachConsole error on tab close.
- [ ] Review and merge committed and local edits. Try changing a file during review, a dirty target, a failing Git hook and a conflict. Verify the project stays intact on conflict and the workspace remains recoverable.
- [ ] Check ignored files survive merge. Cancel discard, try the wrong name, then confirm the exact name on a disposable copy. Verify the other workspace and original folder are untouched.
- [ ] Repeat on a real Mac, including sibling folder permissions, paths with spaces, login shell and terminal shutdown.

## Phase 7 - History and final polish

- [ ] In scratch projects on Windows and a real Mac, use Claude Code and Codex, rename and review sessions, restart and search by ID, title and workspace. Check that hidden sessions open in Details and old records produce no alerts.
- [ ] Resume a real Codex session idle over eight hours. Check a second click focuses its tab, a new turn returns to monitoring and a missing file or retired workspace prevents resume. Verify an unavailable Claude session opens only its project.
- [ ] Switch projects through history with unsaved edits. Check Cancel, Save and Discard, keyboard navigation, narrow windows, large text and lists over 50 entries. Remove a throwaway project and check its saved history is cleared.
- [ ] Run the outstanding checks above before updating the installed app. Record the CLI versions, platform and any discrepancies.
