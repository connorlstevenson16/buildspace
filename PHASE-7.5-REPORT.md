# Phase 7.5 completion report (2026-12-22)

Goal: give the orchestrator a big objective, walk away for an hour, and come back to finished, tested work that is ready to review.

**In short:** the team works with all three AIs. Four small projects were built from one request each, without copying anything between terminals. Walking away for an hour isn't reliable yet when Claude Code agents take part, because they stop for permission questions.

"Orchestrator, agent, subagent" are the names on screen for what the brief calls Sun, planet and moon.

| Label | Meaning |
|---|---|
| **Verified** | Works, and was seen working with real AIs |
| **Rehearsed** | Works in the real app with the real AI programs, connected to a stand-in instead of an account |
| **Tested** | Covered by automated tests only |

## 1. What was built

- The orchestrator makes a plan, opens agents, hears about their results by itself, checks them, asks for changes and starts the next task.
- One small menu per project decides how much it may do alone.
- You can take over any agent, and pause or stop everything.
- After a restart the team waits for you, then goes on where it was.
- Nothing about the look, the terminals, the galaxy or working without a team was replaced.

## 2. How it fits together

- Every AI is a normal session in its own terminal. Agents work in their own copy of the project, on their own branch.
- AIs ask BuildSpace for things with one command, `buildspace`. It passes requests through files in a private folder per terminal. The folder tells BuildSpace who is asking. There is no network connection.
- The main process decides on every request: `crew-rules.js` (who may do what), `crew-work.js` (plans, tasks, reviews), `crew-mail.js` (messages), `crew-copies.js` (files between copies), `resources.js` (room for more agents), `crew-store.js` (saved data).
- The older Team panel engine is still in the code with its tests, but nothing starts it.

## 3. The three modes

Set in the small menu beside the project's name.

- **Manual:** you open agents and hand out work. The orchestrator can only advise.
- **Approval-based (default):** it proposes a plan, and you say yes or no once for the whole plan.
- **Autonomous:** it plans, opens agents, checks work and asks for changes by itself, using the AIs you allowed in **Team settings**.

In every mode, only you can merge, throw work away, answer permission questions or change the mode. A change counts immediately, also for work that was already waiting.

## 4. How agents hear from each other

- A message is saved first, then delivered, and only counts as read once the AI has shown that it got it.
- **Claude Code** is woken by a hook that waits in the background. **Codex** is woken with its own `codex queue` command. **Antigravity** keeps `buildspace wait` running in the background, and wakes by itself when that ends. Nothing is typed into a terminal.
- Nobody is woken while you type there, during a permission question or in the middle of a turn. Several results at once make one wake-up.
- Finished means the agent reported it, BuildSpace saved it, your test commands passed and the orchestrator accepted it. A quiet terminal never counts as finished.
- Another AI's words are always marked as such, so they can't pass for yours.

## 5. Questions and permissions

- Questions go up one step at a time: subagent, agent, orchestrator, you.
- When an AI asks for permission, its row says **Waiting for you** and the orchestrator is told. You answer in that terminal. BuildSpace never answers, and no AI can.
- The other agents go on.

## 6. Taking control

- Watching changes nothing. **Take control** makes an agent yours, and the orchestrator can't give it work until you choose **Return to orchestrator**.
- After that the orchestrator is told what changed, and old instructions are checked again before they count.
- It survives a restart.

## 7. How many agents

- No fixed number. New agents wait in line below about 1.5 GB of free memory or 2 GB of disk space, or while the processor is above 92%.
- The team pauses and asks you after 15 new agents within ten minutes, or about three hours of work.
- A single task waits for you after 3 failed tries or 4 rounds of changes. The others go on.
- Subagents can't open anyone. Agents can't open an orchestrator.
- You can set your own limit in **Team settings**.

## 8. After a restart or crash

- BuildSpace opens with the team paused and nothing running. **Resume the team** checks what is really there and continues the same conversations.
- Accepted tasks aren't done again. Orders that no longer make sense are dropped.
- A half-made copy or an interrupted merge is finished or undone, or shown to you first when files could be lost.

## 9. Code between agents

- A task starts only when the work it waits for is accepted and really in its copy.
- Tests and reviews belong to one exact saved version. If the work changes, they count no longer.
- Clashes between copies are found before merging. The orchestrator says in which order to merge. Only you merge.

## 10. Files changed

New in `src/main`: `crew-copies.js`, `crew-mail.js`, `crew-rules.js`, `crew-store.js`, `crew-work.js`, `resources.js`, `adapters/codex/queue.js`. New elsewhere: `src/renderer/team-menu.js`, `src/cli/claude-agent.json`, `src/cli/asking`, `src/main/adapters/antigravity/terminal-settings.js`, and the tests `crew-copies`, `crew-parts`, `crew-work` and `antigravity-terminal`.

Changed in `src/main`: `crew.js`, `crew-terminals.js`, `db.js`, `link.js`, `main.js`, `monitor.js`, `notify.js`, `orchestration-schema.js`, `platform.js`, `preload.cjs`, `settings.js`, `tab-registry.js`, `terminal.js`. Changed elsewhere: the `buildspace` command in `src/cli`, `app.js`, `index.html`, `settings.js`, `styles.css` and `workspace-view.js` in `src/renderer`, `crew-view.js` and `session-labels.js` in `src/shared`, related tests, and the documents. Exact list: `git diff --stat 099ad6b..HEAD`.

## 11. Saved data

Version 12 adds seven tables for team rules, objectives, tasks, requests, messages, takeovers and a log. Existing data isn't changed. An older BuildSpace can't open the data afterwards, so make a backup before updating.

## 12. Automated tests

484 of 484 pass on Windows, up from 399. The AIs in them are stand-ins. An independent review of the first version found 22 problems, 6 of them serious. All are fixed, each with a test.

## 13. Live tests

In throwaway projects, with the owner's OK. Tests 1 and 2: Claude Code 2.1.355 and Codex 0.179.0, 30 of the allowed 85 replies. Tests 3 and 4 added Antigravity 1.6.2, about 12 of the allowed 40 replies.

1. **Tip calculator, Approval-based, 15 replies.** A refused plan, an approved one, a takeover and a restart in the middle. Result: a working program with 13 passing tests.
2. **Weather notes, Autonomous, 15 replies, 21 minutes.** Page, server, database, tests and documentation. Codex built the server while Claude built the page. A second Codex agent combined, checked and corrected them. The finished app was then started and tested once more outside BuildSpace: it works, and its 49 tests pass.
3. **Unit converter, Autonomous, Antigravity as the orchestrator, 7 replies, under 3 minutes.** It planned, had Codex write the calculation and then Claude Code the program, was woken by both results, read them and accepted them. The program works, and its 7 tests pass.
4. **Word counter, Autonomous, Antigravity as an agent under Claude Code, 5 replies, 3 minutes.** It wrote the code and tests, opened a Codex subagent for the README, was woken by its result, checked and accepted it, and reported. The program works, and its 13 tests pass. This was also the first real subagent.

No project's main branch was touched.

**Seen in tests 3 and 4, and fixed:** Antigravity started its waiting command twice, which cost one unneeded reply. Three times it put several `buildspace` commands on one line, and each time that needed permission. "Always allow" was chosen there, so those three exact lines are now saved in the owner's own Antigravity settings. Apart from trusting its folder, no agent stopped for permission in either test.

**What went less well in the second test**

- At least eight permission questions stopped the work: six from the Claude Code agent, one from a Codex agent, one from the orchestrator. The first came after six minutes. With nobody there, the work would have stopped at that point.
- Two Claude Code terminals were switched to Claude's auto mode while a question was being answered, so their last steps ran without asking. BuildSpace starts every Claude Code terminal in manual mode, and neither BuildSpace nor the test script made that switch. What ran afterwards was checked: tests, screenshots and reports.

**Fixed because of the live tests:** the orchestrator couldn't add to a task that hadn't started, a finished agent was described as waiting for you, quitting without the window's close button could hang, and a status check could still be running when the database closed.

## 14. What each AI supports

| | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Orchestrator | Verified | Rehearsed | Verified |
| Agent | Verified | Verified | Verified |
| Opens a subagent | Tested | Rehearsed | Verified |
| Hears news by itself | Verified | Verified | Verified |
| Permission question shows on its row | Verified | Verified | Rehearsed |
| Edits its own copy without asking | Verified | Verified | Rehearsed |
| Runs commands without asking | Only `buildspace` | Inside its sandbox | Only `buildspace` |
| Continues after a restart | Verified | Rehearsed | Rehearsed |
| Out of quota is recognized | Rehearsed | Rehearsed | Best guess |

## 15. Limits of the providers and subscriptions

- Claude Code and Antigravity ask before most commands, and once per folder whether you trust it. Every agent's copy is a new folder.
- On a personal account Antigravity starts in its own auto mode unless told otherwise. BuildSpace starts it in the mode that asks.
- BuildSpace can't see how much quota is left. It only notices when an AI says it ran out.
- If extra usage is turned on at Claude, or Codex credits were bought, going past a plan's limit can use them. BuildSpace can't see or block that.
- Codex asks once to trust three `buildspace` hooks, and again if an update changes them.
- On Windows, `%NAME%`, double quotes or a lone `&` in what Codex tells `buildspace` can arrive changed.

## 16. Security

- No network connection, telemetry, accounts or API use by BuildSpace. It reads no login files, and passes no option that skips permissions.
- A copy is not a security barrier. Programs an agent runs have the access its AI's own settings give them.
- Your saved test commands run agent-written code with your account's access. API keys are removed first.
- An agent can change tests or installed packages. That is pointed out to the orchestrator and in **Review**, and doesn't stop the team. So look at it before merging.
- Messages between AIs are saved in BuildSpace's data folder. Keep passwords out.

## 17. Known gaps

- **Partly built:** walking away for an hour, see 13. Agents that only read still get a copy of their own.
- **Not shown:** when you switch a Claude Code terminal to auto mode, BuildSpace doesn't say so.
- **Antigravity** now hears news by itself and shows its permission questions. An earlier version of this report said that wasn't possible, which was wrong. If its waiting command is stopped, it hears nothing until you write to it, and its row says so.
- **Awaiting real use:** Codex as the orchestrator, Antigravity as a subagent, solving a clash between two real agents, and noticing changes that merge cleanly but break each other.
- **Not looked at during the live tests:** the galaxy. Its lines and signals come from real relationships and messages, and are covered by tests.
- **Mac:** written, never run on one.
- **Kept for a later decision:** the old Team panel engine.

## 18. What still works as before

Checked in the real app without a team: several terminals, `claude` and `codex` typed by hand, two projects side by side, editing with autosave, Git changes, and an independent agent in its own copy. The tests from before this phase still run and pass.

## 19. Acceptance scenarios

**A. Autonomous**
- [x] Plan, several real agents, the right assignments, own copies
- [x] Work side by side, progress notes, results reach the orchestrator by themselves
- [x] Follow-up work starts by itself, dependencies respected, code available where it's needed
- [x] Tests, review and final report. Only you can merge
- [x] Changes requested (seen in the first live test)
- [x] A real subagent (seen in the fourth live test: Codex, under an Antigravity agent)
- [ ] The galaxy during the run: not looked at
- [ ] An hour without anyone there: it needed answers at least eight times

**B. Approval-based**
- [x] Plan proposed, refused, changed, approved. Nothing opened before the yes
- [x] The same plan can't be asked for twice, and `buildspace` can't get around the approval (automated tests)

**C. Taking control**
- [x] Take control, give a different instruction, orchestrator told and unable to override it, return, orchestrator catches up

**D. Restart**
- [x] Work kept, real state checked, nothing repeated, messages handled, nothing started before **Resume**. BuildSpace was ended the hard way here, because closing it hung. That is fixed

**E. Without a team**
- [x] All steps, with stand-ins instead of real accounts

## 20. Ready for Phase 8?

**Not yet.** The parts Phase 8 needs are there and held up: rules, messages, tasks, recovery and your control over all of it. Two things should come first:

1. **Decide what Claude Code agents may do without asking.** An improvement loop that stops every few minutes isn't useful, and one that asks nothing isn't safe.
2. **Use it on real work for a while**, including a clash between two agents.
