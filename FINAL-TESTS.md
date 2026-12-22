# Final verification after all phases

Use throwaway Git repositories, scratch BUDDY_DATA_DIR and isolated CLI settings. Keep real projects, credentials and raw transcripts out of test artifacts. Record platform, versions and results here. Live model tests need separate authorization under the offline rule.

## Authorized live subscription checks, Windows, 2026-12-13

Used Claude Code 2.1.346 with a Claude Max login and Codex CLI 0.177.4 with a ChatGPT login. The CLI processes used their normal subscription authentication, with API key environment variables removed, in a disposable BuildSpace Git workspace. No trust or account settings were changed. These were command-line tests with BuildSpace monitoring and local event replay. The providers may retain the test sessions in their own histories.

- [x] Claude Code in manual mode read the test file and returned its exact contents. BuildSpace associated the running session with the workspace, showed the read step and parsed the final answer.
- [x] Codex reported two rejected command launches in the first test and another rejection on retry. The CLI still exited successfully. The corrected parser recognized both failed steps on replay of the first session. A sanitized fixture covers this case.
- [x] With the non-admin Windows sandbox explicitly selected for the test, Codex copied the file successfully. Claude Code read the copy in the same workspace and returned the expected value. No app launch settings were changed.
- [x] Codex resumed the same thread and recalled the previous result. BuildSpace showed working, cleared the previous reply, emitted one finished event, and allowed marking the result reviewed. Replaying the two finished turns back to back also reset review and emitted one event after the fix.
- [x] 199 automated tests passed, including fast follow-ups for both providers. The live Claude command was a print-mode session. Its fast background follow-up behavior was covered with simulated data.

Still open are interactive terminal and daemon behavior, trusted hooks, human approval and denial, questions, helpers and interruption, Claude background controls, OS alerts and clipboard, and real Mac testing. The live command rejection happened without a human prompt. A monitor event does not establish desktop notification delivery.

## Windows integration run, 2026-12-13

Windows 11 build 26300, Electron 45.6.1, Node 26.13.0, Git 2.56.0.windows.4, Claude Code 2.1.346 and Codex CLI 0.177.4. Used disposable repositories, isolated app and CLI data, and no live model requests. All 195 automated tests passed. A box below stays open when part of its scenario still needs real users, providers or hardware.

- [x] Offline Codex stdio probe initialized, listed no scratch threads and reported all 11 configured hooks untrusted with zero errors or warnings. Claude Code returned an empty scratch agent list.
- [x] Adapter checks passed with neither provider, Claude alone, Codex alone and both. Used the real Claude list command or a PATH without Claude, and two simulated Codex sessions in one folder or an empty home.
- [x] Fixed split UTF-8 characters in an 8 MiB rollout and missing helper approvals beyond the last 64 KiB of a hook log. Verified malformed lines, redaction, hook removal and clearing after a helper event. Serialized concurrent reads and protected workspaces during catch-up.
- [x] In Electron with simulated Codex data, a permission prompt offered terminal review without a draft box. Mocked clipboard denial kept the terminal closed. Ctrl+Enter normalized a multiline draft. A local CLI stand-in received no submission. Current and day-old sessions each launched once and reused their tab. Cancel, Hide instead and Close tab passed.
- [x] With 16 simulated sessions, a helper, long names and Details open, reproduced overlapping captions. Retested at 220 and 520 px sidebar widths with zoom. Dense orbits now keep their spacing. Captions without room are omitted, with names available on hover and in the sidebar.
- [x] With neither CLI on PATH, created two workspaces in a path with spaces, checked file sources and terminal guards, then restarted Electron. Confirmed both copies persisted. Canceled discard, rejected a wrong name, then discarded only the named copy.
- [x] Checked PowerShell PIDs after tab close while Electron was still running, and after app exit. No tested shell remained. The node-pty helper still logs an AttachConsole error. Detached CLI descendants remain unverified.
- [x] Git integration tests covered review changes, dirty target, conflict rollback, ignored files and failing pre-commit and pre-merge-commit hooks. The original branch and workspace edits survived both hook failures and a later retry merged successfully.
- [x] Searched a 60-row history across two pages. Switched projects through history with unsaved Monaco edits, checked the workspace guard and exercised Cancel, Save and Discard changes. Verified the saved text on disk. Monaco reported its existing main-thread fallback.

Still needed are live provider and daemon behavior, trusted hook and real permission flows, native clipboard and notification interactions, and real macOS checks. No installed build was replaced.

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
- [x] Review and merge committed and local edits. Try changing a file during review, a dirty target, a failing Git hook and a conflict. Verify the project stays intact on conflict and the workspace remains recoverable.
- [x] Check ignored files survive merge. Cancel discard, try the wrong name, then confirm the exact name on a disposable copy. Verify the other workspace and original folder are untouched.
- [ ] Repeat on a real Mac, including sibling folder permissions, paths with spaces, login shell and terminal shutdown.

## Phase 7 - History and final polish

- [ ] In scratch projects on Windows and a real Mac, use Claude Code and Codex, rename and review sessions, restart and search by ID, title and workspace. Check that hidden sessions open in Details and old records produce no alerts.
- [ ] Resume a real Codex session idle over eight hours. Check a second click focuses its tab, a new turn returns to monitoring and a missing file or retired workspace prevents resume. Verify an unavailable Claude session opens only its project.
- [ ] Switch projects through history with unsaved edits. Check Cancel, Save and Discard, keyboard navigation, narrow windows, large text and lists over 50 entries. Remove a throwaway project and check its saved history is cleared.
- [ ] Run the outstanding checks above before updating the installed app. Record the CLI versions, platform and any discrepancies.

## Antigravity watch-only integration (2026-12-21)

- [ ] Outside the sandbox on Windows, verify `readSummariesDb` against the real `~/.gemini/antigravity-cli/conversation_summaries.db` schema (`conversation_id`, `title`, `workspace_uris`, `last_modified_time`, `conversation_parents`) and confirm WAL-mode concurrent reads work while `agy` is running.
- [ ] Run a real `agy` session inside a throwaway project folder in BuildSpace: confirm merged sidebar row, working/done/failed/needs-you states, `ask_question` wait clearing, `invoke_subagent` helper moon, and closing reply.
- [ ] Verify reopening an Antigravity session with `agy --resume <id>` from both the sidebar and Session history (reusing an open tab, close warning wording, app quit warning).
- [ ] Merge `node scripts/antigravity-hook.mjs --config` into a scratch `hooks.json` and confirm real hook event payloads, non-blocking execution, and redaction in `buildspace-events/`.
- [ ] Test on a real Mac: `agy` process matching via `ps`, `file://` URI matching, `agy --resume <id>` in login shell, and history filter/UI.

## Teams that write code (2026-12-21)

- [x] Run `node spike/writing-probe.mjs --up-to-18-turns` with approval. Passed 2026-12-21 in 15 turns. Any further run needs fresh approval.
- [ ] Check that an Antigravity command request reaches the Requests tab. In that run it was cancelled together with a denied edit.
- [ ] In a throwaway project, run one objective in Approval-based and one in Autonomous from the real app. Check the alerts, the Requests tab, Allow once and Deny, the combined review and the merge.
- [ ] Take control of a writing agent in the middle of a task, change something, release it, and check that the orchestrator is told and nothing is lost.
- [ ] Close the app during a writing turn, during tests and during combining. Reopen it and check that work is kept and nothing resumes by itself.
- [ ] Use a project with an install step, one with no tests and one with failing tests. Check the time limit stops a test that never ends, including its child processes.
- [ ] Run out of included quota on one AI and check that the others carry on.
- [ ] Repeat all of this on a real Mac.

## Teams as terminals (2026-12-21)

Replaces the Team panel. Checked on Windows with scratch data and stand-in AIs: opening the orchestrator, two agents and a subagent, `buildspace` in each terminal, tabs, sidebar and galaxy. With the real Claude Code and Codex: they start with BuildSpace's options, with no message sent. Still to check with real AIs:

- [ ] Start an orchestrator with each of the three AIs. It runs `buildspace brief` before its first reply. (Antigravity gets this as its first message.)
- [ ] Ask it for an agent. It asks first, its AI's permission prompt appears, and the agent opens without taking over the screen.
- [ ] The agent shows **Check its terminal** while its AI asks about trusting the folder, and starts by itself after you accept.
- [ ] Finish something directly with an agent, then ask the orchestrator what's new. It already knows.
- [ ] Do the same with an AI you started in an ordinary terminal.
- [ ] Codex can run `buildspace` from its sandbox, or asks to run it outside.
- [ ] Close BuildSpace, reopen it and continue the last orchestrator conversation.
- [ ] Review and merge an agent's copy.
- [ ] All of it on a real Mac.

### Own copies and clashes (2026-12-21)

Checked in the app on Windows with a stand-in Claude: New agent, both clash labels, merging one agent with one click, the other's merge being blocked, **Solve** typing its request without sending it, closed agents, and the warning for two AIs in the main folder. Still to check with real AIs:

- [ ] **New agent** with each of the three AIs. It waits for you, and the orchestrator hears about it.
- [ ] Two agents change the same line. Both rows show it, and the orchestrator brings it up.
- [ ] Merge one, use **Solve** on the other, press Enter. It brings in your branch, solves the clash and runs the tests. Try it with Codex and Antigravity too.
- [ ] One agent renames something another uses. The orchestrator notices from `buildspace changes`.
- [ ] Close an agent, click its row and carry on in the same conversation.
- [ ] A large project: comparing copies stays quick and quiet.
- [ ] Close BuildSpace and open it again. The orchestrator is listed as Closed, and **Continue** brings back the same conversation. Try it with each of the three AIs. (Checked with a stand-in Claude.)

### News without asking (2026-12-21)

Checked offline with the real Claude Code and Codex programs and a stand-in server. Still to check with real AIs:

- [ ] Codex shows **Hooks need review** once. After trusting it, it doesn't ask again, also after a restart.
- [ ] Finish something with an agent, then ask the orchestrator something unrelated. It knows, without running a command, and doesn't go off topic.
- [ ] Two agents clash. The orchestrator brings it up by itself with your next message.
- [ ] An Antigravity orchestrator keeps `buildspace wait` running and hears about news by itself.
- [ ] On a real Mac, with both AIs.

### When things go wrong (2026-12-21)

Checked with stand-ins, and offline with the real Claude Code and Codex programs. Still to check:

- [ ] A Claude Code agent finishes something and the orchestrator knows, with real AIs.
- [ ] An AI really runs out of quota: its row says **Out of quota**, and the orchestrator mentions it. Note Antigravity's exact wording.
- [ ] Quit an AI inside its terminal. After about 10 seconds the row offers **Continue**, and it returns to the same conversation.
- [ ] Turn the PC off while agents work. Everything is listed afterwards and nothing is lost.
- [ ] The same on a real Mac.

### Bigger projects (2026-12-21)

- [x] 10,000 files, 8 copies and 95 made-up sessions on Windows. Numbers are in ORCHESTRATION_ROADMAP.md, Phase 7.
- [ ] A real agent installs packages in a project without a `.gitignore`. The row says so, **Review** offers **Ignore**, and the orchestrator brings it up.
- [ ] A real project the size the owner works with, for a day. Typing in terminals stays smooth.
- [ ] The same on a real Mac.

## Phase 7.5 - A team that works by itself (2026-12-22)

Checked offline in the real app on Windows, with the real Claude Code and Codex programs and a stand-in server that plays the AIs. No quota used. This proves that messages, tasks and controls work. It says nothing about how well real AIs plan or build.

- [x] One objective from plan to finish, with Claude Code and with Codex as the orchestrator: agents working side by side, a question answered, work sent back and redone, a third task that waits for both and gets their files.
- [x] The orchestrator and Codex agents are woken by themselves, without typing in a terminal.
- [x] An agent opens a real subagent, gets its report and accepts it.
- [x] Codex asks for permission. The row says it waits for the user, other agents go on, and after "no" nothing was written.
- [x] Take control, talk to the agent, return it. The orchestrator's request in between is refused.
- [x] Pause, resume and stop.
- [x] Close BuildSpace in the middle, reopen, resume. Same conversations, nothing done twice.
- [x] The project's own branch is untouched in all of these.

With real AIs, on Windows, authorized by the owner on 2026-12-22. Claude Code 2.1.355 as the orchestrator and one agent, Codex 0.179.0 as the other. A tip calculator in a throwaway project, 15 AI replies. A script typed the user's messages and clicked. The owner answered trust and permission questions.

- [x] **A**, except for the two points below. Autonomous: "Weather notes", a small app with frontend, backend, database, tests and docs. Finished in 21 minutes with 15 AI replies. Codex wrote the backend while Claude Code wrote the frontend. The orchestrator heard about each result by itself, read it and accepted it. A second Codex agent got both parts in its copy, reviewed them, fixed small problems and wrote the README. Afterwards the app was started and its 49 tests were run once more outside BuildSpace. The main branch was untouched.
  - [ ] Nobody opened a subagent, because the work didn't call for one. That has only been rehearsed with stand-ins.
  - [ ] It could not have run for an hour alone. Permission questions stopped the Claude Code agent six times (about four minutes in all), the second Codex agent once and the orchestrator once. While answering, two Claude Code terminals were also switched to its auto mode, so the last steps of both ran without asking. BuildSpace starts every Claude Code terminal in manual mode, and neither it nor the test script made that switch.
  - The galaxy wasn't looked at during this run.
- [x] **B** Approval-based: a plan was refused, and nothing opened. A changed plan was approved, and its agents opened. That the same plan can't be asked for twice is covered by tests, not by this run.
- [x] **C** Took control of the Codex agent and gave it an extra task. The orchestrator said it couldn't send it anything meanwhile. After the return it read the new version, asked for the outstanding change, checked it and accepted it.
- [x] **D** BuildSpace ended without closing properly while an agent was starting. After reopening it was paused with nothing running. **Resume** went on, nothing was done twice, and the objective finished with 13 passing tests. The main branch was untouched.
- [x] **E** In the real app with stand-ins, no quota: three terminals, `claude` and `codex` typed by hand and both recognized, a second project with its own terminal, back to the first with everything still running, a file edited and saved by itself, its Git change shown, and an independent agent in its own copy. No orchestrator, mode Manual, and nothing started by itself.
- [x] **Antigravity** 1.6.2 as the orchestrator of a Codex and a Claude Code agent (unit converter, 7 AI replies, under 3 minutes), and as an agent under Claude Code with a Codex subagent (word counter, 5 replies, 3 minutes). It was woken by every result without anything being typed. Both programs were run afterwards and their 7 and 13 tests pass. Main branches untouched. Authorized by the owner, up to 40 replies.
  - [ ] Its permission question on its row, and continuing after a restart, were only seen with stand-in replies.
  - [ ] Antigravity as a subagent.
  - The projects were in the Temp folder, where Antigravity never asks before writing files. That it asks outside its copy was checked elsewhere, offline.
- [ ] An old chat made the orchestrator with a real AI. With the real programs and stand-in replies it worked for all three: a background chat, a chat in a terminal, one with unsaved files in its own worktree, and while another orchestrator was open.
- [ ] Everything above on a real Mac.
