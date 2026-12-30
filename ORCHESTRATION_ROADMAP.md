# BuildSpace orchestration roadmap

Owner specification and handoff • 2026-12-21 • Windows 11 first, macOS pending real hardware

Preserve the multi-terminal workspace. Add an optional lead that takes a single objective through planning, delegation, review and consolidation. Eventually allow bounded continuous improvement with direct human oversight. Target the practical coordination workflows of T3 Code and Orca while retaining BuildSpace's identity and galaxy. Remote access, mobile, hosting and cloud sync are out of scope.

Work in reviewable phases. Update this document and local STATUS.md with files, decisions, results, limitations, security, preserved workflows, next work and decisions needed. Commit scoped checkpoints. The owner approved through Phase 5. Stop after each phase for review. Use plain JS modules, few dependencies and existing infrastructure. No fake providers, synthetic production events, decorative agent links or unavailable features advertised as working. Tests may use sanitized fixtures. Live provider work requires authorization and throwaway repos. Keep personal data and the installed app untouched during testing.

## Phase 0 • Audit and reuse map

- Electron main.js owns IPC, project selection, lifecycle, trust, Git and provider operations. preload.cjs exposes a fixed bridge. app.js and workspace-view.js render controls through modal.js. Keep context isolation, Node off, strict CSP, textContent and el.style. Treat transcripts, messages, repository text, commands and tool output as untrusted.
- terminal.js owns node-pty, tab-registry.js protects ordinary and resumed tabs. shell:open uses childEnv and platform.js for PowerShell or login shell. Keep switch, hide, reopen, scrollback, pop-out where available, multiple terminals, close/quit warnings and independent CLI use. Preserve Files, Monaco save/conflict and unsaved-edit checks, Git setup, labels, history, review flags, shortcuts and alerts.
- adapters/adapter.js documents the contract. combined.js polls optional providers independently and routes by tool. Strict listing for worktree safety must fail closed. monitor.js polls about every two seconds, filters trust processes, matches cwd via state.js and derives capabilities, transcript activity, helpers, file counts and snapshots. session-capabilities.js gates operations. open-session.js checks ownership and reuses tabs. Distinguish provider turn, persistent session, terminal view, orchestration identity and assignment.
- graph.js draws project galaxies, a project sun, session planets and reported helper dots. Keep the manual projection, camera, hover, reduced motion and sidebar. Manual project suns have no authority. Never infer an agent from a visual position.
- db.js uses node:sqlite WAL. Keep projects, path-owned workspaces, session_meta, settings and bounded session_history (250/project, no transcript bodies). Pruning, rename, tab close or reconnect must not destroy run history. Removed projects must never transfer authority through reused integer IDs.
- workspaces.js creates sibling worktrees with generated branches, checks marker/backlink, registration, common directory, root and branch, dirty/busy state, review version, sensitive paths and ignored files. git.js and finish.js also support legacy Claude copies under .claude/worktrees. Keep these ownership paths distinct. Preserve conflict abort, typed discard, cleanup protections and explicit confirmation. Never reuse legacy leftover deletion for managed workspaces.
- Earlier AGENTS.md attributed Claude flags to Codex. CLAUDE.md omitted Antigravity and oversimplified reconnect. SPIKE.md records version-specific experiments including isolated Codex stdio handshake and unresolved proxy probe. README's Windows-only introduction coexists with experimental Mac instructions. Historical notes about API summaries and automatic launches are obsolete.

### Provider evidence and gates

Official references reviewed 2026-12-21. Recheck installed versions, schemas and terms before enabling each operation. Documentation alone does not verify local clients.

**Claude Code** currently uses global agents JSON with local filtering, transcript and helper files, interactive shell mapping, background transfer, attach, confirmed stop/removal and limited user reply. Dormant session:new validates project, starts manual background worktree with optional prompt and attaches. trust:open and trust-watch match a listed pid after interactive trust. Reuse validation and trust, never automate acceptance. [CLI](https://code.claude.com/docs/en/cli-reference) covers agents, attach, background and resume. [Programmatic mode](https://code.claude.com/docs/en/headless) has print, JSON, stream-json I/O, results, schemas and session continuation. Print and background are separate. [Hooks](https://code.claude.com/docs/en/hooks) expose lifecycle signals, [subagents](https://code.claude.com/docs/en/sub-agents) have permission inheritance and [MCP](https://code.claude.com/docs/en/mcp) supports local stdio. Never turn the current user-triggered PTY quick reply into a dispatch protocol.

**Codex** currently uses local rollout/index observation, optional passive hooks, process association and visible user-requested resume. Owner authorizes future managed execution. Prefer [App Server](https://learn.chatgpt.com/docs/app-server) default stdio JSONL, initialize/initialized, account/read, thread list/read/start/resume, turn start/steer/interrupt, item and completion events and approval requests for owned conversations. [Noninteractive execution](https://learn.chatgpt.com/docs/non-interactive-mode) offers JSON events for discrete work. Verify [helpers](https://learn.chatgpt.com/docs/agent-configuration/subagents), [stdio MCP](https://learn.chatgpt.com/docs/extend/mcp) and [hooks](https://learn.chatgpt.com/docs/hooks). Never assume access to another daemon's active turn.

**Antigravity** has local transcript, summary DB, optional hooks, helper indicators, history and visible agy --resume path in the current working copy. Real schema, resume and hooks remain unverified. [Google CLI headless](https://antigravity.google/docs/cli/headless/) describes cached login, print, stream-json input/output, result and --conversation ID. This does not verify interactive --resume or safe control. Keep observation fallback until permissions, billing and version compatibility are proven.

[Claude authentication](https://code.claude.com/docs/en/authentication) distinguishes subscription and API credentials. [Anthropic usage policy](https://code.claude.com/docs/en/legal-and-compliance) sets conditions for running the unmodified CLI in a product, including commercial terms and authentication by each end user. Review current terms before distribution. A working CLI experiment does not establish permission to embed subscription-backed automation. Keep the user's own interactive CLI available. Gate managed routing on an explicitly permitted mechanism. Agent SDK/API or cloud inference can require separate billing and must not be silently introduced. [Codex authentication](https://learn.chatgpt.com/docs/auth) distinguishes ChatGPT subscription from usage-based API keys. Prefer existing supported CLI logins. Check only official readiness and effective billing mode, fail closed on ambiguity, disclose paid alternatives before implementation. No token extraction, credential files, account logging, new API key requirement or mandatory service.

## Architecture and authority

User action → fixed preload operation → main validation and transaction → durable event and pending work → bounded scheduler → provider adapter → normalized result → main validation → state and event → snapshot, history and notifications. The Sun reasons, proposes, answers, reviews and recommends improvements. BuildSpace enforces identity, transitions, DAG, assignment, workspaces, resources, permissions, scheduling, transport, recovery and stopping conditions independently.

No BuildSpace outbound calls, network listeners, telemetry or accounts. Only authenticated provider tools communicate with their services. Preserve childEnv filtering including ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN. No automatic approvals, bypass flags, silent terminal input or agent-as-user. Never grant agents control of policy, scope, evaluation, environment or oversight. Require human confirmation cards for destructive operations including stop, merge, discard, Git init and first commit. Typed discard and safe initial focus. Explicit deployment approval. Never force-push, overwrite unrelated changes, discard automatically or commit secrets. Keep OS differences in platform.js with both platforms tested. Use disposable Git repos in TEMP and scratch BUDDY_DATA_DIR only.

## Phase 1 • Local foundation

Use additive versioned transactional migrations. Scope every lookup and relationship by project and applicable run. Persist opaque IDs, timestamps, authoritative actor, lifecycle and audit trail. Reject invalid, cross-project, cross-run, stale or repeated mutations. Separate observation from enrollment. No automatic adoption of manual CLIs. Bind known sessions with actual provider, stable key and owned working directory. Visibility conveys no right to control a provider.

- Galaxy = project. One active Sun by default. Planets belong to that Sun, moons to their actual planet. No recursion below moons. Distinguish provider-native and BuildSpace-managed helpers. Save provider, model if known, role, name, parent, session, workspace, lifecycle, activity and manual control. Preserve old leads, tasks and results on replacement.
- Per-project execution defaults to Manual with zero delegation. Approval-based and Autonomous govern how far an approved exchange may run. Switching mid-run pauses delegation and preserves sessions. Continuous improvement is a separate future opt-in with independent budget enforcement. Configuration alone never starts work.
- Runs store original objective, lead, mode, plan, status, timestamps, final summary and failure. Tasks store title, description, instructions, acceptance criteria, priority, assignee, workspace, state, retry count, completion summary and times. Directed prerequisites must be acyclic and satisfied before start. User cancellation is terminal. No stale replay after takeover.
- Messages store ID, run, authenticated sender, recipient, optional task, type, content, delivery, acknowledgement and times. Types cover assignment, progress, question, answer, blocker, satisfied dependency, completion, review request/result, revision, cancellation, approval request, intervention and control acquisition/release. Audit lifecycle, assignments, transfers, interventions, failures and permission decisions. Record task and message identity durably. Never execute on database open. Minimize sensitive data.
- Future artifacts reference changed files, commits, diffs, tests, reports, docs and structured output by project/run/task/agent. Add these with consumption and retention controls. Backlog and memory arrive in Phase 8.

## Phase 2 • Provider control

Extend adapters with capability discovery per installation, version and session. Include installation/auth readiness, list, managed start and initial prompt, follow-up, event stream, transcript, permission and error detection, completion, interrupt, resume, stop, native helper discovery, structured results, attach and takeover. Advertise only verified operations. Provide unavailable states and observation fallback. Never infer success from idle or process exit. Correlate thread, turn, tool and permission IDs. Verify approved and denied paths, questions, limits, errors, interruptions, helpers and reconnection with authorized real sessions. Keep provider details inside adapters.

## Phase 3 • Local communication

Prefer separate main-owned provider stdio channels with structured tool requests or equivalent typed output per session. Where a CLI launches an MCP child, prove a private inherited IPC channel back to main before enabling it. No ports, shared writable DB or assumed sender fields. Bind channel to project, role, agent, session, workspace and revocable generation. Reject impersonation, unrelated data, malformed or oversized requests and unauthorized tools. Multiple clients share main's serialized state authority. Limit tools to scoped agent/task lookup, create/delegate/update, inbox/send, report progress/blocker/question/result, request review/workspace, list artifacts and propose improvement. Peers communicate with Sun and user visibility. Helpers report to their parent. No manual copy/paste.

Persist intents before sending, correlate provider receipts, acknowledge once, deduplicate requests and reconcile after disconnect. Unknown external outcomes require inspection before retry. Never blindly resend on restart. Recheck permissions, takeover and dependencies immediately before delivery. Audit unavailable agents, failures and interventions.

## Phase 4 • Human control and functional galaxy

- Sun is the default conversation. Select supported provider/model, change lead without losing history, submit objectives, inspect plans, tasks, agents, pending decisions, summaries, backlog and settings, pause or cancel. Show overall state.
- Planet opens its actual session, role, instructions, assignments, directory, changes, helpers, activity, communication and results. Support direct questions, instructions, redirect, priority, reassignment, revision, interrupt, cancel, pause and confirmed stop where available. Moons show parent, scope, status, transcript and result. Label native versus managed. Never promise independent messaging, stop, resume or direct control without provider support.
- Observation does not interrupt, take control or spawn another session. Reconnect views, support concurrent tabs, split views, independent agents and ordinary shells. For structured providers show a faithful conversation with available messages, commands, output, tool calls and approvals. Show history, files, blockers, dependencies, tests, usage and prior tasks where exposed. Never retrieve hidden reasoning.
- Authenticated human instructions outrank automation. Notify the Sun of intervention, hold execution-changing messages and new assignments under visible per-agent takeover, preserve work and monitoring, update dependents, let others continue. Only user releases with summary and reconciliation. Never replay stale instructions or undo cancellation.
- Retain galaxy design with actual parent orbits and directional pulses only on real messages including peer, delegation and completion traffic. Restrained indicators for idle, planning, working, waiting on dependencies or approval, blocked, reviewing, completed, failed, disconnected, paused and manual. Respect reduced motion and dense layouts. Accessible list/task management. Avoid clutter and decorative communication.
- Optional chronological feed filters by project, run, agent, provider, task, type, error and approval. Navigate to related session, task, message or workspace. Notifications offer Sun only (consolidate), Sun plus important events, all activity and manual inspection. Always expose critical failures and required decisions.

## Phase 5 • Autonomous coordination

Sun reads repository, instructions, architecture and memory, decomposes objective with dependencies and parallel opportunities, proposes existing/new agents, roles, models, scoped context and workspace needs. User reviews when required. Main validates graph and limits, provisions approved resources and schedules eligible independent work. Workers report progress, questions, blockers, assistance requests, files, tests and structured completion. Sun resolves questions, requests helpers, reassigns failures within policy, reviews, requests revisions and coordinates integration tests. Return consolidated review and user decisions. Never conflate a report with approval.

Conservative per-project settings cover lead and worker defaults, models by role, manual/automatic assignment, plan and additional-agent approvals, isolation, notifications, safe concurrency, depth, retries, elapsed time and improvement budgets. No numeric cap on planets or moons. Bound actual work with resource checks, subscription availability, duplicate prevention, depth, elapsed time and approvals. Start with approvals on and no unattended retries. Enforce global pause and stop, bounded restarts, cancellation priority, duplicate prevention and usage limits. No infinite failure loops.

## Phase 6 • Git integration

Provision approved implementation branches and worktrees, avoid needless copies for read-only research. Track ownership, base commit, task, agent, branch and artifacts. Detect overlapping changes and conflicts. Require prerequisite commits or reviewed artifacts actually present in dependent workspaces before starting. Use approved integration steps, consolidated diffs and test evidence, explicit merge approval, conflict abort and safe cleanup. Keep unsuccessful work isolated.

## Phase 7 • Reliability and polish

Stress concurrency, crowded graphs, provider failure, ambiguous outcomes, restarts, disconnected sessions, stale queues, permissions, takeover, migrations and recovery. Review security, resource use, performance and docs. Exercise Windows and a real Mac including shells, case-sensitive volumes, installs, alerts and direct control. Record versions and deferred checks.

### Part 1: when things go wrong • 2026-12-21

A merge, a discard and a new copy were cut off before every Git command, and in the middle of the risky ones, in throwaway projects.

- Found and fixed: a copy cut off while being made or removed looked like one whose files were deleted, and merging it would have deleted them from the project. Copies with a missing folder, a lost Git link or a leftover Git lock had no way forward. A half-finished merge asked the user to commit changes that weren't theirs.
- Now each risky step leaves a note first (SQLite version 11, `workspaces.step`), and `src/main/mend.js` finishes it, undoes it or asks.
- Found and fixed: replies from Claude Code sessions in terminals never reached the orchestrator, because Claude Code never calls them done. Earlier tests used filled-in data and missed it.
- An AI that ran out of quota or stopped with an error is shown as that, with its reason, and the orchestrator is told. An AI that closed or crashed inside its terminal gets **Continue**.

### Part 2, bigger projects • 2026-12-21

Measured on one PC with a throwaway project of 10,000 files, up to 8 agents' copies with overlapping changes, and 95 made-up sessions in 12 projects.

- The clash check ran about 130 Git commands one after another and repeated them all every time. Now a few run at once and answers about fixed commits are kept. With 6 copies: from 8.0 s to 3.8 s the first time and 1.8 s when nothing changed.
- 19,000 new files that Git isn't told to ignore made every check take 27 s, close to the limit where the copy was silently skipped. They are left out now (3.8 s), shown on the row, told to the orchestrator, and **Review** asks about them first.
- Found and fixed: once an agent committed a file of more than about 32 MB, **Review** failed, so its copy could be neither merged nor discarded.
- Sessions without a conversation file made the background process search every Claude folder every two seconds. With 95 of them that took about 30% of a core, now 3 to 5%.
- Fine as they were: the galaxy and sidebar (60 frames a second with 40 agents), Files with 19,000 changed files, and reading long conversations (8 working agents, 20 MB each, under 10 ms at a time).
- Not changed: reviewing thousands of new files in full still takes about half a minute, and merging them longer. Not measured: projects far over 10,000 files, a slow disk, a Mac.

Next: what the owner finds in daily use. Open questions: handing an agent's copy to a different AI when one runs out of quota, and Mac checks. Files now saves by itself, so a crash loses about the last second of typing at most.

## Phase 8 • Bounded continuous improvement

Explicit enablement only. Inspect repository, goals, instructions and editable memory. Establish baseline, gather evidence, compare prior attempts, rank by benefit, risk and effort. Persist backlog ID, project, description, evidence, expected benefit, priority, risk, evaluation criteria, status, run, prior attempts and user decisions. Select in-scope work, delegate, test, seek independent review where available, compare baseline, present successful changes for approval, record rejections and failures, then reevaluate limits.

Allow categories for bugs, performance, coverage, reliability, error handling, docs, maintainability, accessibility, dependencies, defensive security, UX and debt. Exclude specified categories, directories, files and systems. Require evidence such as reproducing a bug, passing regression tests, measured speedup, handled errors or reduced duplication. Never churn stable code, weaken tests or safeguards, or alter benchmarks to manufacture gains. User can inspect, edit and delete memory of decisions, preferences, improvements, rejections, failures, limitations, debt, evaluations and constraints.

Pause or stop on user request, time/cycle/resource cap, provider limit, no worthwhile candidate, repeated failure, unreliable tests, pending decision, scope violation or unexpected behavior. Optional local scheduled evening reviews, weekly coverage checks and significant-change triggers use identical limits and approvals. For BuildSpace itself use separate worktrees and test environments. Protect effective permissions, policy, budgets, evaluation, approval rules, runtime and oversight from autonomous edits. Require human review and authorization for protected changes. Never replace the running app with an unreviewed build.

## End-to-end acceptance gates

A. In a disposable repo with authorized real sessions choose Claude Code as Sun. Ask for a sample frontend, backend, automated tests and documentation divided between Claude Code and Codex. Observe plan, parallel planets, a helper where supported, isolated work, progress and blockers, testing waiting for actual implementation, structured results, review, accurate galaxy, changed files, tests and summary. User chooses merges. Restart retains history. No copy/paste. Record any provider policy gap.

B. Watch a working planet without interruption, take control, redirect it, verify Sun notification and continued unrelated work without override. Inspect changes, release, reconcile and verify activity history.

C. With orchestration disabled open multiple terminals, launch Claude Code and Codex manually, switch projects, inspect files and Git. No Sun, tasks or setup needed. Also verify with no providers installed.

D. In a disposable project with known defects enable continuous improvement for at most three cycles. Ask to improve reliability and coverage while preserving functionality. Verify evidence, delegation, tests, independent review, baseline comparisons, isolated failures, user approval, direct intervention, stop at limit or exhaustion and consolidated report.

## Orchestration Phase 0 checkpoint • 2026-12-21

Audited source and official docs, aligned AGENTS.md and CLAUDE.md, wrote this roadmap. workspaces.js uses resolved paths plus filesystem identity for case aliases. git.js predicts reviewed content in an isolated index and object directory, checks staged tree and verifies commit tree and parent before merging. Legacy finish.js (main and renderer), main.js and preload.cjs pass the review version. Hooks still run and can change the local commit, in which case integration stops and the copy stays. Git filters may run during review. No provider, install or personal data changes.

Windows Node 26.13 scratch baseline 209/209, then 212/212 with workspace regressions. Final focused run 3/3 including stronger case alias and legacy stale review in test/workspaces.test.js and test/git.test.js. Hook rejection worked with fresh TEMP/TMP and isolated global Git config. Earlier shell failure not reproduced, cause unknown. Existing terminal, monitor, Git conflict and network guard tests passed. UI, live providers, Mac paths and hooks still need real checks. Next is local persistence only. No owner decision needed.

## Orchestration Phase 1 checkpoint • 2026-12-21

Phase 0 is 5cad014. Phase 1 adds src/main/orchestration-schema.js and orchestration.js, integrates db.js and monitor.js and adds test/orchestration.test.js. The database opens the legacy schema and version 1 inside a transaction, rejects newer versions and preserves old records. Removed projects detach from their orchestration scope permanently. Re-adding a path starts fresh in manual mode. No archive recovery UI. Lead replacement between runs retires the old team and retains history. One unfinished run per project.

Main-only entry point is db.orchestration(projectId, monitor). Configure explicitly, enroll by sessionKey with parent and role, optionally bind a verified native helper ID for observation, and startRun with a known Sun. Monitor updates linked activity without copying transcript bodies. user(run) and forSession(run, trustedKey) are separate write surfaces. Never expose the latter factory or choose its key from a request. Phase 3 must bind it to an authenticated transport. Only the user opens execution from planning, accepts task review, cancels, records decisions or releases control. Takeover revokes old writers, holds messages, blocks in-flight task records without terminating processes and requires reconciliation. IDs reject duplicate insertions, state transitions and audit rows commit together. No restart dispatch. Objectives, task text, messages and summaries are local plain text. Keep secrets out and define retention before enabling ingestion.

Windows scratch suite 224/224 with no skips, including 11 new migration, monitor, authority, DAG, takeover, failure and restart tests. Changed production JS syntax checked. The suite includes existing uncommitted Antigravity changes, left separate. Existing terminal, session, Files, Git and no-network tests passed. No new dependencies, orchestration IPC, UI controls, provider execution, delivery, scheduler, install or real user data testing. Continuous mode is configuration only. No live provider, Electron interaction or real Mac verification. Still needed on Mac are migration/reopen, path aliases and case-sensitive worktrees, hooks, terminal/session behavior and existing install checks.

Stop here for owner review. Phase 2 begins with version and billing checks, owned Codex stdio conversations, Claude policy verification and observation fallbacks. No decision blocks Phase 1. Do not assume approval for live turns, new charges or subscription routing.

## Orchestration Phase 2 checkpoint • 2026-12-21

Implemented new owned conversations through src/main/adapters/managed.js, stdio.js, claude-code/managed.js and codex/managed.js. Integrated adapter.js, combined.js, main.js, platform.js, finish.js and orchestration.js. Added test/managed.test.js, spike/managed-probe.mjs, spike/fixtures/managed-turns.json and SPIKE.md findings. No dependencies or renderer IPC added. The earlier audit describes the baseline. Existing sessions keep their manual attach/resume behavior. No automatically adopted CLI, login file access, terminal injection, new listener or direct BuildSpace outbound call.

Main binds adapter.managed after opening the database. readiness and open require an orchestrated project and an optional registered workspace. find(projectId, key) returns the same main-only conversation. send, observe, snapshot, interrupt, decide where available, and close support direct user operation. The combined monitor overlays an owned session on its matching watcher row, protects its workspace and exposes its actual session key for explicit enrollment. No product UI launches one yet. Do not give agents this user handle. Phase 3 needs an authenticated, permission-checked broker with takeover and delivery guards.

Windows scratch suite 232/232 including eight managed tests with pre-existing uncommitted Antigravity changes. Syntax checks passed. Real Claude 2.1.354 and Codex 0.179.0 each answered two subscription prompts correctly including context recall. No further prompts authorized. CLI-reported billing and permissions were checked before use. No invoice audit. Standard terminals, file watcher fallback, Git safety, no-network tests and manual mode remain intact.

Limitations include conservative read-only operation, Claude prompt denial instead of in-stream grants, Codex one-request command decisions, bounded in-memory conversation events and no managed restart or worktree writing. Protocol replay covers failures, stale requests and interruption. Live approval, cancellation, tool calls, reconnect, edited files, provider limits, simultaneous sessions, Electron UI and real Mac verification remain open. Keep public distribution of managed Claude routing gated on applicable terms. Antigravity stays observation-only with its existing explicit reopen path. No install, push or personal project tests. Stop for review before Phase 3. No decision required for this checkpoint.

Isolated staged-tree verification also passed 222/222 tests without the separate Antigravity work. The working copy includes ten additional tests.

## Orchestration Phase 3 checkpoint • 2026-12-21

Main-only communication is implemented in src/main/communication.js and message-protocol.js, with orchestration.js, orchestration-schema.js and the three managed.js adapter modules updated. Tests live in test/communication.test.js and test/managed.test.js. See spike/communication-probe.mjs, spike/fixtures/communication.json and SPIKE.md for the live evidence.

Use api.communication(run, adapter.managed) in trusted main code after user plan approval. delegate(taskId) routes an assigned task through the worker's parent. discuss creates a scoped exchange between peers or parent and child. deliver handles one turn. relay defaults to three turns and caps at six, returning the next message ID or inbox item. followUp accepts an explicit human response to an outstanding report after the lead summary. acknowledge records user receipt. Intervention, takeover, release and cancellation enqueue notices for an available lead. Delivery requires an explicit call. The event log remains authoritative even if the lead is under manual control.

SQLite v2 persists dispatch, authority generations, parent messages and receipts. No legacy message is automatically routed. Each attempt is reserved transactionally. Main verifies the owned channel, project, role relationships, workspace, run, dependency and control state, including a final pre-write check. Typed replies can supply only permitted message types and text. They cannot select an identity or authorize any operation. Completion leaves work in review. Startup fails abandoned reservations, marks potentially sent requests uncertain and blocks uncertain worker tasks for reconciliation. Never replay them. Busy channels leave messages queued. There is one initial delegation per task. Failed routes require inspection and may need a fresh task. No credential access, terminal injection, new listener, provider permission grant, API key fallback, new dependency or renderer bridge. Local message content is plaintext. Keep sensitive material out.

Windows scratch tests passed 237/237 with only this phase over HEAD and 247/247 with the separate Antigravity work. Covered routing, helpers, peer review, progress protocol, clarification, takeover races, intervention, cancellation, duplicate suppression, v1 migration, restart, busy and disconnected sessions, adapter pre-write refusal and existing terminal, Git and manual-mode safeguards. Two authorized read-only exchanges used four Claude and two Codex prompts total. The first failed its expected completion assertion and correctly preserved a blocker caused by missing timestamps. The second passed with a complete trace. Both returned the worker-only trace ID to the Sun and persisted across database reopen. No further live prompts authorized. CLI usage checks do not verify invoices.

Stop for review. Phase 4 should add user-facing controls, inspection, timeline and real galaxy state. Keep handles in main and surface critical failures and approvals independently of notifications. No UI exposure yet, automatic scheduler, native helper control, session reconnect, unattended edits, installation or push. Peer and helper paths have offline tests only. Interactive UI, real Mac operation and provider distribution eligibility remain unverified. No owner decision blocks this checkpoint.

## Orchestration Phase 4 checkpoint • 2026-12-21

The project header now offers Manual, Approval-based and Autonomous. Manual remains the default. SQLite v3 stores policy, notification preference and revision separately from the run mode. Mode changes pause running plans, preserve current sessions and reject stale dispatch. In-flight provider work can still finish and require reconciliation. No automatic resume. Continuous improvement remains off and separate. No planet or moon count limit. Moons cannot create more helpers.

Use Team to open a real read-only Sun with a local provider, then add planets and their moons. Choose existing workspaces where available. The Sun can propose a plan. The user defines the tasks, dependencies and assignments, approves the plan and starts each exchange. Approval-based permits one provider turn per confirmation. Autonomous permits up to four turns per explicitly started exchange, sufficient for Sun, worker and helper reports. This bounds delivery, independent of team size. No automatic hiring or scheduling yet. Show all sessions returns to the traditional project view. Team retirement preserves history and requires confirmation.

The galaxy uses persisted relationships and actual delivery events. The inspector supports observation, direct messages with takeover, explicit release, reconciliation, interruption, pending provider decisions, session close, workspace inspection and review. Tasks support priority, reassignment before dispatch, cancellation, follow-up, revision and human acceptance. Global pause and confirmed stop target enabled runs. Manual terminals and takeovers stay under user control. Activity merges projects and filters events. The four notification settings filter existing desktop alerts within global settings. Pending approvals remain in-app. Managed sessions stay in main. Provider data is rendered as text. No new dependencies, listeners, credential reads, provider grants or API fallback.

Files include src/main/team.js, main.js, preload.cjs, adapters/managed.js, orchestration.js, orchestration-schema.js and communication.js, src/renderer/app.js, graph.js, index.html, team-view.js and team.css, src/shared/team-view.js, test/communication.test.js, managed.test.js and team-view.test.js, this roadmap and local STATUS.md.

Windows verification passed 249/249 in a clean scratch tree and 259/259 including the separate uncommitted Antigravity work. Includes manual operation, Git, terminal, migration, direct control, scoped approval, revision, priority, cancellation, stale preflight, duplicate and recovery checks. Projection tests used 100 planets and 100 moons. This is not a live concurrency benchmark. Electron scratch captures with the previous real exchange database showed saved review data and disconnected agents. Confirmed all three dropdown changes, preserved paused state and filtered activity in the UI. No new provider prompts. No personal projects, install or push.

Limitations include one structured inspector at a time, provider default models, no new terminal split layout, no managed reconnection after exit, no native helper control and no verification of live desktop approvals, concurrent provider limits or macOS. Desktop notification consolidation and automatic intervention delivery remain coordination work. The active conversation buffer is bounded. Stored task and message history is local plaintext. Recheck provider terms before public distribution. No decision needed to review this checkpoint.

Stop before Phase 5. Next implement validated planning, automatic team creation within the selected permissions, scheduling, bounded resource use and recovery. Do not turn on autonomous execution simply because the preference was saved in Phase 4. Reconfirm expanded authority when adding automatic spawning.

## Orchestration Phase 5 checkpoint • 2026-12-21

Read-only coordination now uses Markdown role and communication instructions, a project briefing and a validated JSON plan. New files under src/main/orchestration include briefing.js, plan.js, coordinator.js and instructions for the Sun, planets, moons, communication and review. Updated src/main/team.js, orchestration.js, orchestration-schema.js, communication.js, message-protocol.js and src/renderer/team-view.js. Tests and evidence are in test/coordination.test.js, test/communication.test.js, spike/coordination-probe.mjs, spike/fixtures/coordination.json, SPIKE.md and README.md.

The project does not need special instruction files. The Sun gets user-selected excerpts, eligible team identities and up to three past project outcomes. Workers get parent identity, scoped task instructions, selected excerpts and relevant accepted results. Supplied content is untrusted. Only local user-selected paths are read, with bounded UTF-8 excerpts, link and traversal rejection and basic secret screening. Screening is incomplete. Plans and messages can quote files in plaintext. Use nonsensitive material. No automatic project scan, terminal injection, credential access, API fallback, new network listener or dependency.

Main validates provider and role constraints, unique keys, graph, budgets and assignments. Approval-based users authorize provisioning and individual turns. Autonomous creation and scheduling require separate consent on each objective or an explicit plan approval. Defaults are 12 total managed coordination turns, 15 minutes, two concurrent scheduled turns and no automatic retry. No independent numeric cap on team size. Phase 4 manual planning remains available. Direct user turns are separate from coordination budgets. Main persists proposals, bindings, budget charges, review and interruption state in SQLite v4. Human acceptance gates downstream tasks. Continue explicitly after resolving blockers or accepting prerequisites. Interventions invalidate affected work and ongoing scheduling can deliver new notices. Separate unconfirmed messages never auto-replay. User-confirmed replacement after an acknowledged blocker preserves history. Restart pauses coordinated runs. Saved consolidated results can be accepted offline.

Windows verification passed 262/262 isolated and 272/272 with unrelated Antigravity work. The real authorized five-turn proof passed with one Claude Code Sun and one automatically created Codex planet. Electron displayed the persisted review in a scratch copy. No other live turns authorized. Parallel execution, helper provisioning, policy races, budget exhaustion, replacement and offline acceptance were tested without live providers. No edits or tests run by managed agents. No personal app data, push or installation. Manual terminal and Git safety suites passed.

Remaining limitations include provider-default models, user-selected context, no live managed reconnection, no unattended failure retries, human confirmation for revisions and blocked reassignment, no live multi-worker stress or Mac validation. No claim of independent software implementation. Stop for review before Phase 6, which should address authorized worktree creation, provider write boundaries, test evidence and safe integration. No required owner decision for this checkpoint.

## Orchestration Phase 6 checkpoint • 2026-12-21

The owner approved Phase 6 with these decisions: agents write code, the three AIs are equals in every role, saved tests run by themselves, passing work moves on in Autonomous with an alert, and only the owner merges. CLAUDE.md and AGENTS.md carry the rules.

Commits are fcc9e7a (the earlier Antigravity watching work, alone), ea77da5 (mode switching, waiting time, slow workers, routed answers, hooks), 9f16109 (Antigravity in teams), 53d4aa8 (permission inbox), 09733b9 (editing, tests, combining) and the review fixes that follow it. New modules are src/main/locks.js and, under src/main/orchestration, work.js, limits.js, checks.js and instructions/workspace.md. SQLite is at version 8.

How it works. Approving a plan opens each editing agent in its own worktree, only after its provider confirms narrower limits. Edits inside it are allowed. Everything else is recorded in the inbox for the user. After every turn BuildSpace compares the workspace, tool settings, submodules and shared Git settings with the state before, and pauses an agent that went further. BuildSpace commits, runs the saved commands on that exact commit and shows reviewers its own record. Accepted work is merged in dependency order into one combined workspace and tested there. A clash or failure restores it and goes back to the author, at most twice without the user. The user merges the combined workspace through the existing review card.

An independent review of 09733b9 found twelve defects, all confirmed and fixed with regression tests. Redone work could be marked complete without joining the result. A combination could stay in place unproven after a restart or failed cleanup. Cancelled work could still join. The user's edits during tests could be lost. Ignored files, a rewritten test script, a planted npm.cmd or results of older test commands could make work look tested. Interrupting could end an agent. A folder in use left a stuck entry. Several tool settings were unprotected, and accepted work could be blamed on the next author. The last good commit is now written to a hidden ref before anything unproven is added, and acceptance and task completion happen in one step.

Verification. Windows scratch suite 335/335. New tests use real repositories, worktrees, commits, tests and merges with stand-in replies. The real Claude Code 2.1.354, codex-cli 0.179.0 and agy 1.6.1 confirmed their writing limits by handshake, without a prompt. Screens were checked with scratch data. On 2026-12-21 the owner approved one live run of spike/writing-probe.mjs, which passed in 15 turns (10 Claude Code, 3 Codex, 2 Antigravity) and under three minutes. A Claude Code Sun planned three tasks. Codex, Antigravity and Claude Code each wrote one file in their own workspace, the last using the first two. Codex gave the second opinion on Claude's work. Six test runs passed, the work was combined and merged in the throwaway repository, and its own branch had not moved before that. Asked to leave their workspaces, all three were stopped: Codex and Antigravity asked and were denied, Claude Code refused by itself. No further live turns are authorized.

Limits. Claude Code refuses edits outside its workspace itself, so those never reach the inbox, and it has no shell in a team. Denying one Antigravity request ends its turn, and whether its command requests reach the inbox is still unproven. The live run had no clash, correction, takeover or moon, and used the controller, not the app window. Test commands run agent-written code with the user's account access. This is not a sandbox. Provider limits on Windows are only as strong as each CLI's own. `agy` opens its own localhost listener while it runs. Repository hooks do not run for agent work. Reviewers see a shortened diff for large changes. Rewritten tests are allowed but named in the evidence and the alert. Files Git ignores are never saved, and a copy whose agent wrote some is kept until the user discards it. Hidden refs under refs/buildspace keep set-aside work until its workspace goes, and the user's own set-aside edits after that. Projects with old CRLF files and a new `text` attribute look edited from the start and cannot be combined until that is committed. Managed conversations still cannot reconnect after a restart. Nothing here has run on a Mac.

Suggested for Phase 7: reconnecting managed sessions, live multi-agent stress, provider limits running out mid-run and Mac checks.

## Terminal-native redesign • 2026-12-21

After trying Phase 6, the owner found the Team panel too much and asked for something simpler: start in the orchestrator's own terminal, open agents only when needed, hop into any of them, and have the orchestrator know what happened elsewhere without being told. Names are orchestrator, agent and subagent. No budgets to fill in. CLAUDE.md, "Teams are terminals", has the rules.

Built (steps 1 to 3). `src/cli/` is the `buildspace` command, `src/main/link.js` carries its requests as files, `src/main/crew-terminals.js` holds how each AI starts and `src/main/crew.js` is the team. SQLite version 9 adds `crew`, `crew_updates` and `workspaces.ai`. `src/shared/crew-view.js` feeds the galaxy and sidebar. The Team panel, mode picker and objective form are gone from the window. The earlier engine and its saved data stay, unreachable from the UI.

Step 4, built 2026-12-21. News is added to each message the user sends to Claude Code or Codex, by their own hook for that launch. Antigravity keeps `buildspace updates`. SPIKE.md, "Hooks for one launch", has the evidence.

Not proven yet: real AIs using the command, real trust questions in agents' copies, and everything on a Mac. Decide later whether to remove the earlier engine.

### Own copies, clashes and the orchestrator's watch • 2026-12-21

After trying the terminals, the owner asked for every agent to branch off by default, a clear difference between an agent and a terminal, and a way to handle two agents changing the same lines. They made watching for clashes and hidden breakage the orchestrator's job.

`src/main/clash.js` compares the copies when someone finishes a turn, a copy comes or goes, every minute during work and every three minutes otherwise. `buildspace changes` gives the orchestrator the overview, and each agent's actual changes. SQLite version 10 lets an agent exist without an orchestrator. The Workspaces list is gone: each agent's row has its state and **Review**.

Limits. A clean test-merge says nothing about whether the code works together. That depends on the orchestrator reading the changes, or on an agent testing them together. Not yet tried with real AIs or on a large project. (Large projects: see Phase 7, part 2.)

A closed orchestrator now stays in the list and, dimmed, in the centre of the galaxy, with one click to continue. Before, it vanished after a restart and the owner thought it was gone.

## Phase 7.5 • Orchestration reliability and autonomy readiness • started 2026-12-22

Goal: give the orchestrator one complex objective, walk away for an hour, and come back to finished, tested work that is ready to review, unless a decision only the user can make got in the way. Phase 8 (continuous improvement) is not part of this.

### Audit (7.5.1)

Baseline: 399 of 399 tests at `099ad6b`, run in an isolated clone with its own temp and data folders.

What the terminal team already had: real terminals per agent, one copy and branch each, private folders that decide who is asking, news added to the user's next message, clash checks, crash recovery for copies.

What was missing for unattended work:
- An idle orchestrator only heard news when the user sent a message.
- Nothing in the main process decided whether an AI could open an agent. The only gate was the AI's own permission prompt.
- No tasks, dependencies, approvals, takeover, pause or stop in the terminal team. They exist only in the earlier engine, which nothing in the window starts.
- An agent working by itself stopped at its first file edit, because Claude Code's manual mode asks for each one.
- Finished work never reached another agent's copy.
- A hard limit of 24 terminals.

Reused from the earlier engine: the migration chain and transactions, `orchestration/checks.js` (the user's test commands without API keys), `commitWork` and `bringIn` in `workspaces.js`, and its rules about plans, revisions and authority. Not revived: the engine itself (`team.js`, `orchestration.js`, `communication.js`, the managed adapters). It drives hidden conversations instead of terminals, and running both would mean two sources of truth. It stays with its tests and saved data.

Documentation that didn't match: README said "Windows only for now" above working Mac instructions. CLAUDE.md said there is no mode picker, which this phase changes at the owner's request.

### How an idle AI is woken

Checked offline with the real programs, a fake key and a stand-in server (SPIKE.md, "Waking an idle session").

| AI | Mechanism | Typed into the terminal? |
|---|---|---|
| Claude Code | A `Stop` and `SessionStart` hook with `asyncRewake`, for that launch only. Claude Code labels it as not user input | No |
| Codex | Its own command, `codex queue --thread <id>`, with one fixed sentence that says it is from BuildSpace | No |
| Antigravity | It keeps `buildspace wait` running in the background. The command ends when there is news, and Antigravity starts a turn by itself (since 2026-12-22) | No |

### Plan

| Step | Content |
|---|---|
| 7.5.2 | `crew-rules.js`: Manual, Approval-based and Autonomous per project, checked in the main process for every request. SQLite version 12 |
| 7.5.3 | `crew-mail.js`: saved messages, delivery by hook, wake-up or command, and proof that they were read |
| 7.5.4 | `crew-work.js`: objective, tasks, dependencies and reviews. Accepted work is brought into the copy that needs it |
| 7.5.5 | Permission prompts reported to the right row, questions that go up one level at a time, **Take control** and **Return to orchestrator** |
| 7.5.6 | `resources.js`: memory, processor, disk and pace. Work waits in line instead of being refused. Provider limits, stalls and restarts |
| 7.5.7 | Results tied to commits, tests tied to the commit they ran on, an order to merge in |
| 7.5.8 | One small menu beside the project's name, approval on the orchestrator's row, task state on each agent's row |
| 7.5.9 | Tests and an independent security review |
| 7.5.10 | Live scenarios A to E, only after the owner agrees to the quota they use |

### Decisions

- Screen names stay orchestrator, agent and subagent.
- Every project starts in Approval-based. It keeps what the owner likes today, asking before an agent opens, and moves that gate into BuildSpace. Settings from the old panel are not carried over, so no project becomes Autonomous by itself.
- Only work from an approved plan wakes anyone. Sessions the user opened alone still add their news to the next message, so they cost no extra turns.
- An agent with an approved task may edit its own copy without asking. Commands still ask, except `buildspace`. Agents save and test through `buildspace done` and `buildspace check`, so they rarely need any other.
- BuildSpace never merges into the user's branch. Finished work is brought together in the copy of the last task, or listed in an order to merge.
- After a restart nothing continues by itself. The user clicks **Resume**.

### Result (2026-12-22)

Steps 7.5.1 to 7.5.9 are built. The owner allowed the live scenarios (7.5.10) on 2026-12-22. Results are in FINAL-TESTS.md.

- **Tests**: 484 of 484 on Windows, up from 399. The AIs in them are stand-ins.
- **Rehearsals**: whole objectives in the real app with the real Claude Code and Codex programs, talking to a local stand-in server instead of an account. The list is in FINAL-TESTS.md. They prove the plumbing, not how well real AIs plan or code.
- **Independent review** of the first version: 22 findings, 6 of them serious, among them running a command through a crafted message, accepting work that wasn't tested, and one AI's text passing for the user's decision. All are fixed, each with a test.
- **Found by rehearsing**: Codex refuses `--add-dir` when continuing a conversation, so agents stayed silent after a restart. A question could close itself. The orchestrator could answer an agent that was waiting for the user's permission. An agent that was just starting when the user pressed Stop was still told to begin. A half-written plan was forgotten after a restart. All fixed.
- **Found with real AIs**: the orchestrator couldn't add to a task that hadn't started, an agent that had finished its turn was described as waiting for the user, quitting without the window's close button could hang, and Claude Code agents asked permission for shell commands they didn't need. The first three are fixed. Agents are now told what doesn't need a question; no permission was loosened. In the second live run that advice wasn't enough: see the limits below.
- **Antigravity as an equal**: the owner asked why it was left out. It now wakes by itself, shows its permission questions, starts in the mode that asks, and edits only its own copy without asking. Rehearsed offline with its real program, including a restart, then tested live as the orchestrator and as an agent.
- **Existing chats** (2026-12-22): a chat the user already had can become the orchestrator, for all three AIs. A new orchestrator also reads what the other chats in the project last said. They stay the user's: it can't give them work.
- **Closing chats** (2026-12-22): every listed chat can be closed and leaves the list, also one that is stuck or whose folder is gone. Its conversation and files stay.
- **Database**: version 12 adds `crew_rules`, `crew_goals`, `crew_tasks`, `crew_asks`, `crew_mail`, `crew_control` and `crew_log`. Existing data isn't changed.

### Limits that remain

- Antigravity hears nothing while its waiting command isn't running. Its row says so.
- **Walking away for an hour only works as long as no Claude Code agent needs a shell command.** It asks before most of them, and waits. `buildspace check` runs the saved test commands without asking, but in the live run the agent also wanted its own scripts and a browser. Codex asks far less, because it has its own sandbox. Whether the user may allow more for Claude Code agents, per project, is the owner's decision. The rule against starting sessions in `auto` stands until then.
- A user can switch a Claude Code terminal to its auto mode, also while answering a question. BuildSpace doesn't show that. A reopened conversation starts in manual mode again.
- On Windows, Codex passes `buildspace` text through cmd.exe, so `%NAME%`, inner double quotes and a lone `&` in it can arrive changed.
- Copies keep work apart. They aren't a security barrier against a program an agent runs.
- Nothing here has run on a Mac.

## The user steers through the orchestrator • 2026-12-22

Owner: "pretty much all my instruction should go through orchestrator". This replaces the earlier decision that only a click merges.
- A turn counts as the user's when keys were pressed in that terminal right before the message arrived and BuildSpace didn't start the turn. Each message uses up its keys. The text is never read.
- `merge` (orchestrator, user's turn only, any mode), `keep`, and `tell` for agents without a task. New agents still need what the mode says.
- An alert follows the orchestrator's answer to a report, not the report itself, so the user hears one voice.
- Limit: BuildSpace knows that the user wrote, not what they wrote. A misunderstanding in that turn could merge the wrong agent. The merge is local, announced, and can be undone in Git.

## One agent for each part of the project • 2026-12-22

Owner: every new step on the same feature opened another terminal. Now the agent that knows a part goes on with it, in the same terminal, conversation and copy.
- The orchestrator sees the agents it already has, closed ones too, with what each did. A new agent whose name or task looks like a known part is refused until it gives a reason (`--new`), which the plan card shows.
- A busy agent finishes first, and the new task waits. Before it starts, the agent's copy gets the latest main branch. A clash there is its first job.
- Limits: the match is a guess from the names. An agent merged with **Review** has no copy left, so it can't be continued. Not yet tried with real AIs.

## New agents are shared out over the AIs • 2026-12-22

Owner: a Claude orchestrator opened only Claude agents (13 of 13 tasks in one project). It had to name an AI each time, didn't know which were installed and never saw how uneven its choices were.
- It leaves out `--with`, and BuildSpace picks: installed, allowed, not out of quota, fewest of the latest six agents, and in a tie not the orchestrator's own kind.
- Its own kind, while another got fewer, is refused without `--why`. The plan card shows that reason.
- Limits: BuildSpace knows which AIs are installed, not which are signed in. An agent that goes on keeps its AI, so existing parts stay where they are. Not yet tried with real AIs.

## A model that fits each task, and alerts for every question • 2026-12-22

Owner: show which model a new agent will use, and choose it with more thought. Reading a document shouldn't take Fable. When in doubt, the better model.
- The orchestrator chooses the model for each new agent (`--model`), which also decides the AI. BuildSpace gives it the list each AI offers this account, with a note on what each model is good at. A first version had BuildSpace turn a difficulty level into a model, but then a hard task could land on Gemini Helium just because it was Antigravity's turn.
- The instructions name no usual model and none to avoid (owner: not always Fable, never ruling out Helium or Opus). Checked on 2026-12-22 with the real text, the real model lists and ten made-up tasks: Opus and Codex each spread them over the same seven models of all three AIs (Helium at different efforts), with Fable once.
- It still sees how the latest agents were spread over the AIs, and is asked to even that out when models fit equally well. That is advice now, not a rule.
- Codex's list comes from its own `models_cache.json`, Antigravity's from `agy models`. Without a list, that AI starts with its usual model.
- Database version 15.
- Alerts: permission questions in Codex and Antigravity turned the row amber but never raised an alert. Fixed. Anything that needs the user while they are in the app now alerts once after they leave.
- Limits: the choice is the orchestrator's judgement, and the notes on Gemini and Claude models are BuildSpace's own, so they need an update when new ones come out. A model the user picks by hand in an agent's terminal is lost when BuildSpace opens that agent again. The whole path hasn't been tried with real agents yet.

## Terminal and status reliability · 2026-12-29

- The sidebar separates open tabs from other chats found in the project. An empty Codex or Antigravity transcript stays in history until it has activity or a tab. `terminal-sessions.js` matches an explicit resume only to its own ID and keeps an established match while that process runs. Ambiguous starts stay separate. Claude retries incomplete parent lookups.
- The project counts distinguish questions from replies ready for review. Both stay amber. `monitor.js` orders refreshes, waits for terminal matching and checks alerts on quiet polls too. `crew.js` updates the display when permission, plan or news state changes, including between polls. A finished plan no longer labels an active turn as finished.
- Database version 16 ties the review flag to the provider turn ID or reply time. Older flags carry forward to the first identifiable reply. No additional transcript text is stored. The upgrade was checked on a disposable version 15 database. No provider launch permissions or billing settings changed.
- Windows checks used a throwaway copy, fixture chats, scratch SQLite and two PowerShell tabs. Follow up with live provider sessions and real Mac hardware, especially two chats starting together, switching conversations inside a running CLI, and a permission question followed quickly by a reply.
- All 560 tests passed with four test files running at once. At default concurrency one run failed during Git setup in `mend.test.js` before reaching the recovery checks. The cause is unconfirmed. The installed app was open and was left running.
