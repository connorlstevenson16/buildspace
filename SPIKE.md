# Phase 0 spike: how Claude Code background sessions really behave

Tested 2026-11-28 on Windows 11, Claude Code CLI 2.1.331 (background sessions reported v2.1.332), Node 26.13, git 2.56.
The test repo was a throwaway git repo in `%TEMP%`. The scripts are `spike/poll.mjs` and `spike/pty-test.mjs`, and real samples are in `spike/fixtures/`.

## TL;DR
The app's core loop works with Claude Code's own commands and nothing extra:

| Need | How | Verified |
|---|---|---|
| Start a session in its own worktree | `claude --bg -w <name> -n <name> --permission-mode manual [prompt]` | yes (with and without a prompt) |
| Read every session's state | `claude agents --json --all --cwd <projectPath>` (~200 ms, no terminal needed) | yes |
| In-app terminal | node-pty spawns `claude.exe attach <id>`; you type into it | yes |
| Close terminal, keep working | kill the attach process; the session keeps running | yes |
| Pop-out terminal | `wt -d <projectPath> claude attach <id>` | yes (you tested it) |
| Steps taken / summaries | transcript JSONL at `~/.claude/projects/<slug>/<sessionId>.jsonl` | yes |
| Instant "needs you" alert | `Notification` hook via `--settings` fires for background sessions | yes (optional) |

## Commands and outputs

### Start
```
claude --bg -w spike-c -n spike-c --model haiku --permission-mode manual "task..."
```
stdout (exit 0):
```
backgrounded · 9405c667 · spike-c
  claude agents             list sessions
  claude attach 9405c667    open in this terminal
  ...
```
The first launch also prints `Starting background service…` on stderr.
Parse the id with `/^backgrounded · (\w+) · (.+)$/m`. The prompt is optional. With no prompt, you get an empty session waiting for you, which is the "New terminal" case.

### Status: `claude agents --json --all [--cwd <path>]`
A JSON array. Real fields:

| field | when | values seen |
|---|---|---|
| `id` | background only | 8-char short id, e.g. `9405c667` |
| `sessionId` | always | UUID (first 8 chars = `id`) |
| `name` | when set | from `-n` |
| `kind` | always | `background`, `interactive` |
| `cwd` | always | **the worktree path while running; changes to the repo root once stopped** |
| `startedAt` | always | Unix ms |
| `pid` | while alive | number |
| `status` | while alive | `busy`, `idle`, `waiting`; **missing for a moment right after start** |
| `state` | background | `working`, `blocked`, `done` (docs also list `failed`, `stopped`) |
| `waitingFor` | when blocked | `permission prompt` (docs: `input needed`, `sandbox request`, `worker request`, `dialog open`) |

`--cwd <repo>` also matches sessions in that repo's worktrees.

### State timelines observed (polled every 2 s)
- **Task, manual mode:** `working/(none)` → `working/busy` → `blocked/waiting/permission prompt` (about 5 s after start) → you approve → `done/idle`.
- **Empty session (no prompt):** `working/idle` → after about 2 min `blocked/idle` with no `waitingFor` → you type → `done/idle`.
- **Task, default (auto) mode:** reaches `done/idle` with no prompt. See the surprise below.

### Mapping to the app's colours
| App state | Rule |
|---|---|
| working (green pulse) | `state=working` and `status=busy` |
| needs you (amber) | `state=blocked`, OR `state=done` and not yet marked reviewed |
| idle/empty (dim) | `state=working` and `status=idle` (session waiting for its first message) |
| done (faded green) | `state=done` and reviewed |
| failed (red) | `state=failed` (not observed yet) |

## Surprises
1. **Background sessions default to auto mode.** With no `--permission-mode`, the log showed `⏵⏵ auto mode on`, and file writes ran without asking. Auto mode means a safety checker built into Claude Code approves actions it judges safe. Because of the "never auto-approve" rule, **the app will always pass `--permission-mode manual`**. With it, writes stop at `permission prompt`, as verified.
2. **`state` alone is misleading.** An empty session shows `state: working` while idle. Always combine it with `status`.
3. **`cwd` changes** from the worktree path to the repo root when a session stops. Match sessions to projects with "is the project path, or starts with `<project>\.claude\worktrees\`".
4. **`claude logs <id>` is a raw terminal screen dump:** ANSI colour codes, redraws, 396 KB for a tiny session. It's useless for summaries. Use the transcript JSONL instead.
5. **The trust prompt blocks scripts.** `claude --bg` in a new folder fails, exit 1:
   `Workspace not trusted. Run 'claude' in <folder> once and accept the trust prompt, then retry.`
   Plan: when you add a project, the app opens `claude` in that folder in the built-in terminal so you can accept the prompt once. Before trust is done, the project shows "needs you".
   **Detecting acceptance (verified 2026-11-29, Claude Code v2.1.332, throwaway repo in %TEMP%):** while the trust prompt shows, the process is *not* in `claude agents --json --all`. About 1 s after choosing "Yes, I trust this folder", it appears as an `interactive` entry with `status: idle` and the **same `pid` as the node-pty process**. "No, exit" is the default choice; it exits with code 1 and is never listed. Note: a `claude` started with this session's `CLAUDE_CODE_*` env vars is never listed at all; the installed app doesn't have them.
6. **The detach key doesn't exit the attach.** `←` returns to the agent view inside the same terminal. That's fine: closing the panel kills the attach process, and the session survives (`pid` still alive, state unchanged).
7. **node-pty on Windows needs the absolute exe path** (`where claude` → `C:\Users\<you>\.local\bin\claude.exe`). node-pty 1.1.0 ships prebuilt Windows binaries, so no compilers are needed. npm 11 warns that the install script didn't run, which doesn't matter because the prebuilt binary loads.
8. **Cleanup is protective.** `claude stop <id>` keeps the worktree. `claude rm <id>` deletes it only if there are no uncommitted changes **and** no commits that don't exist on a remote. In a local-only repo that means it almost never deletes. Clean (unchanged) sessions are removed fully, worktree and branch. The app will need its own "finish" flow (merge branch → `git worktree remove` → `claude rm`), confirmed by you.
9. **The docs mention `claude --bg --exec`, but `--help` doesn't list it.** Not needed; ignored.
10. **The `Notification` hook works for background sessions.** Payload fields: `session_id` (full UUID), `transcript_path`, `cwd`, `hook_event_name`, `message` ("Claude needs your permission"), `notification_type` (`permission_prompt`). It arrived about 6 s *after* polling had already seen `blocked`, so polling stays the primary signal.
11. **Sessions say they didn't commit.** Spike-c's final message: "I didn't commit it." The work sits uncommitted in the worktree until someone commits it.
12. **A `claude` typed into a plain terminal can be moved to the background** (verified 2026-12-02, Claude Code 2.1.334, throwaway repos in %TEMP%, both in a Node script and end to end in the app).
    - While it runs, `claude agents --json` lists it as `kind: "interactive"` with its full `sessionId` and `pid`. That pid's parent process is the terminal's PowerShell (the node-pty pid), which is how the app knows which tab it's in.
    - Ending it (two Ctrl+C was enough in the app; `taskkill /T /F` also worked in the script), then `claude --bg --resume <sessionId> --permission-mode manual` in the same folder brings it back as `kind: "background"` under the **same id** (short id = the first 8 characters of the sessionId). Output: `backgrounded · 62af0fbd (idle — send a prompt to start)` (no name; sample in `spike/fixtures/bg-resume-stdout.txt`). Its name becomes the short id.
    - The conversation carries over (earlier messages shown in the attach, context % kept), and it's in manual mode. It shows `state: "blocked"`, `status: "idle"` until you send something.
    - It kept running after the app quit.
    - It runs in the folder the interactive one ran in (usually the project folder, not a worktree).
12a. **← in an empty message box moves the chat to the background**, like `/background` (verified 2026-12-24, Claude Code 2.1.358, throwaway repo).
    - The `claude` in the terminal ends and a copy goes on in the background under a **new** id, without the terminal's own environment, so `buildspace` can't work there.
    - The old transcript gets a `continued-in` record with the new id. The job's `state.json` may have `movedFromSessionId`.
    - Messages after the move are only in the new chat. Until there is one, `claude --resume <new id>` fails with "No conversation found" and the old id has everything.
    - `disableAgentView: true` in the `--settings` file turns off both for that launch. `asyncRewake` still wakes the chat. `leftArrowOpensAgents: false` had no effect there (the docs call it a global setting).
13. **`claude auth status --json`** (verified 2026-12-02, Claude Code 2.1.335): prints JSON with `loggedIn` (boolean), `authMethod` ("claude.ai"), and account fields (email, organisation, plan). BuildSpace reads only `loggedIn`. Logged-out output not yet seen.

## Transcript format (for "steps taken" and summaries)
Path: `~/.claude/projects/<slug>/<sessionId>.jsonl`. The slug is the session's cwd with `:\/.` replaced by `-`. It's safer to find the file by globbing `*/<sessionId>.jsonl`, or to take `transcript_path` from a hook.
Each line is JSON. The ones we care about have `type` `user` / `assistant`, plus `timestamp`, `isSidechain` (subagent work), and `message.content`, which is either a string (your prompt) or a list of parts: `text`, `tool_use {name, input}`, `tool_result {is_error, content}`, `thinking`. Many other line types (`mode`, `permission-mode`, `api-request`, …) are internal and must be ignored.
This format is **not a documented API**, so the parser must skip anything unexpected and never crash. See `spike/fixtures/transcript-spike-c.jsonl`.

## Codex CLI (watch only)
Verified 2026-12-07 with Codex CLI 0.171.0 (its session service reported 0.174.0), by running `codex.cmd` in a PowerShell pty in a throwaway repo. Every turn ended with an error before Codex did any work, so only what a failed turn shows is proven.

**Seen**
- Session files: `~/.codex/sessions/YYYY/MM/DD/rollout-<local time>-<uuid>.jsonl` (`CODEX_HOME` moves `~/.codex`). One JSON object per line: `timestamp`, `ordinal`, `type`, `payload`.
- Line 1 is `session_meta`: `id`, `cwd`, `timestamp`, `originator` ("codex-tui"), `thread_source` ("user"), `cli_version`. It also holds account ids and a long built-in prompt, so never copy a raw file into the repo.
- The file appears about a second after the first message is sent and is written live. `event_msg` / `task_started` opens a turn, `event_msg` / `task_complete` closes it (`last_agent_message`, `error`, times). A failed turn has `last_agent_message: null` and `error: { message }`.
- Your message is a `response_item` / `message` with role `user` whose `internal_chat_message_metadata_passthrough.content_item_kinds` includes `user.text`. Codex files its own context notes under role `user` too.
- `~/.codex/session_index.jsonl`: `{ id, thread_name, updated_at }` per line, appended on change.
- A new folder shows "Trust this folder?" first; no session file exists until it is answered.
- In a terminal the process chain is powershell → cmd → node → codex.exe (through `codex.cmd`).
- On Ctrl+C it prints "Disconnected from this task. Any running work continues. To reconnect, run: codex resume <id>".

**Not seen yet** (needs a turn that succeeds)
- A successful turn: tool calls, and what a permission prompt looks like in the file. So there is no "needs you" for a Codex approval, and no steps.
- `turn_aborted` (named in Codex's protocol schema) after an interrupt.
- `--worktree`: where the worktree goes, which review & merge would need.
- ~~Whether work really continues after its terminal closes.~~ **Verified 2026-12-12** (TUI 0.171.0, daemon 0.177.3, ChatGPT login): it does. The CLI runs turns in a shared background server (`~/.codex/packages/app-server-daemon/.../codex.exe app-server --managed-daemon`; `--no-daemon` opts out), and commands run under that server's `codex-command-runner`, not under the terminal. Test: `codex "<Start-Sleep 60; write done.txt>"` in a PowerShell pty in a throwaway repo, `pty.kill()` ~15 s in; the TUI process died, the daemon finished the command, `done.txt` appeared and the rollout got `task_complete` (`last_agent_message: "FINISHED"`) ~50 s after the kill. The daemon writes the rollout (its `cli_version` was 0.177.3). No approval was asked for that command. The managed daemon is the CLI's own; the Codex desktop app (`ChatGPT.exe`) runs a separate app-server of its own. `codex app-server daemon version|stop|start` manage it.
  - With no daemon running (`codex app-server daemon stop` first), `codex` started a new one on its own, detached from the terminal, and it survived the kill the same way.
  - Reconnect works: `codex resume <id>` in a fresh pty showed the live turn ("Working (32s …)", "1 background terminal running"), then the command finishing and the reply. Codex 0.171.0 shows an "Update available" prompt on start that blocks until Enter/Esc.
  - The session id is in the rollout's `session_meta` (matched by `cwd`); the TUI shows no id on screen. Until the watcher uses this, a running turn whose file is quiet for 10 minutes is still shown as stopped.
- The local app-server (`codex app-server proxy`, experimental) has `thread/list` and a status with `waitingOnApproval` / `waitingOnUserInput`; a first `initialize` got no answer.

Fixture: `spike/fixtures/codex-rollout-failed-turn.jsonl` (real, with account ids, machine paths, long texts and the error message replaced).

## Leftovers
Three spike sessions (spike-a/b/c) are still listed in `claude agents` because `rm` protected their committed throwaway branches. To clear them, open `claude agents`, select each, and press Ctrl+X twice. Then delete `%LOCALAPPDATA%\Temp\project-buddy-spike-1795930046`.

## Codex parity, Phase 1 (2026-12-13, Windows)

Run `node spike/codex-probe.mjs "<absolute path to native Codex executable>"` with Node 22+ and Git. The probe creates a temporary repo, CODEX_HOME and BUDDY_DATA_DIR and prints the scratch location. It leaves the generated bindings there for inspection. It uses stdio, never requests a model turn, and does not connect to the user's daemon or change their hooks.

**Observed on CLI 0.177.4.** The hooks feature defaults to enabled. A fresh `codex app-server --stdio` answered newline-delimited JSON requests. Send initialize with clientInfo and null capabilities, await its response, then send the initialized notification. thread/list with cwd and useStateDbOnly returned an empty list as expected. This does not resolve the earlier proxy timeout or establish that a separate server sees the live state of another CLI.

hooks/list reported zero warnings and errors for ten command hooks in scratch hooks.json. PermissionRequest, PreToolUse, PostToolUse, SessionStart, SessionEnd, UserPromptSubmit, SubagentStart, SubagentStop, Interrupt and Stop were all enabled and **untrusted**. Never infer that events are flowing from enabled alone. Keep hooks opt-in, leave trust to the user, return no approval decision and keep the existing file watcher usable without hooks. See [Codex hooks](https://learn.chatgpt.com/docs/hooks).

**Declared in the generated v2 protocol.** An active thread can have waitingOnApproval or waitingOnUserInput flags. ThreadStatusChangedNotification includes threadId and status. An idle thread alone does not establish a successful turn. TurnStatus distinguishes completed, interrupted, failed and inProgress. Thread.parentThreadId identifies helpers. ThreadItem includes commandExecution, fileChange, collabAgentToolCall and subAgentActivity. These names are not evidence of matching rollout fields.

**Before enabling live status.** In a throwaway repo with an explicitly authorized live CLI test, capture sanitized event sequences for a successful edit, a denied and an approved request, a question and answer, interruption, and helper start/stop. Verify the waiting indication clears on each path, including denial without a post-tool event. Test two simultaneous sessions and reconnect. Record only event kinds and anonymized relationships. Never log raw hook input, prompts, commands or account data. Keep approvals in the terminal. Do not launch a server from BuildSpace based on this probe.

## Codex monitoring, Phase 3 (2026-12-13)

The Dec 12 throwaway background test yielded a successful rollout. See spike/fixtures/codex-rollout-command.jsonl, reduced to the relevant fields with identifiers and inputs replaced. Its custom_tool_call for exec was already marked completed before the corresponding custom_tool_call_output. The output included an input_text JSON string with a process session_id. A second call using write_stdin returned exit_code 0 before task_complete. Pair by call_id and treat tool input as data only.

The CLI 0.177.4 scratch probe recognized the generated hook commands alongside the earlier test hooks (11 events total, all untrusted, no warnings or errors). This verifies registration only. The optional hook follows the [Codex hook reference](https://learn.chatgpt.com/docs/hooks). Matching session and turn ids are required. A permission event signals an impending prompt, not proof that a person saw it. Another hook could resolve it. Later tool, model or stop events are used to clear the indication. Concurrent calls on one agent can make this imprecise. The reader now replays changed event logs in 64 KiB chunks and caches unchanged results.

Question calls, nonzero exits, interruption and helper lifecycle tests use simulated events. The app does not connect to a daemon or install hooks. See FINAL-TESTS.md for real-client checks before treating those paths as verified.

## Live CLI checks on Windows, 2026-12-13

Codex CLI 0.177.4 in a throwaway BuildSpace worktree emitted a user thread with source `exec`. A rejected launch produced a custom tool output with a first text block beginning `Script failed` and a second beginning `Script error:`. There was no child exit code. The model still replied, the turn completed and the CLI exited zero. See the sanitized shape in `spike/fixtures/codex-rollout-rejected.jsonl`. Treat the step as failed and keep the actual turn outcome and reply.

With user configuration ignored, default Windows command launches in both read-only and workspace-write mode reported an approval request failure. Explicitly selecting the unelevated Windows sandbox for a workspace-write test allowed the copy command to run. This was a test invocation only. The app should continue using the user's own terminal settings.

A resumed turn retained the thread ID, changed the turn ID and recalled the prior answer. Completion identity matters when both polls see a finished session. Replaying this case verified one fresh review event. Claude Code 2.1.346 listed its manual print session as interactive during the read. The Claude transcript retained the read step and reply. No real interactive permission prompt was observed in these checks.

## Managed provider checks on Windows, 2026-12-21

The previous watch-only findings still apply to sessions discovered from files or terminals. Phase 2 gives a separate main-owned channel to new conversations only. The owner authorized up to two subscription prompts per provider for this check. That authorization was used and does not carry over to future tests.

- With fresh TEMP, TMP, BUDDY_DATA_DIR and temporary Git roots, the Codex 0.179.0 offline schema/stdio probe passed. The signed-in CLI needed to run outside the development sandbox. A separate account/read and account/rateLimits/read check reported ChatGPT, ordinary included usage available, no additional credits. Empty thread/start echoed openai, user reviewer, untrusted approvals, readOnly and networkAccess false. Use explicit approvalsReviewer because the generated protocol documents an automatic default for some accounts. Closing stdin allowed clean exit in the managed harness. Killing an initial diagnostic server directly left its Node pipe open, so bound EOF waiting.
- Claude 2.1.354 auth status reported first-party claude.ai login. Do not infer exact plan marketing names from the streaming account label. With --safe-mode --restricted --strict-mcp-config --permission-mode manual --permission-prompts none --tools Read, streaming initialize returned current_permission_mode default and get_usage_detached_v1. get_usage returned rate_limits_available true, active weekly quota, extra_usage.is_enabled false, credits_can_pay no and spend.enabled false. No account identifiers, raw frames or credentials persisted by BuildSpace. These control fields are version-specific. Fail closed on missing support.
- node spike/managed-probe.mjs codex and the equivalent claude-code invocation check readiness only. The optional --two-turns flag requires separate explicit authorization. The harness opens the actual adapter, asks for a random word and then asks for it again without including it. Both CLI processes returned two matching answers on one conversation each, with a fresh usage check before every prompt. Codex emitted item/started and item/completed for agentMessage before turn completion. Claude emitted model, text and a successful result on both turns. spike/fixtures/managed-turns.json reconstructs the minimal protocol fields from these observations with identifiers and output replaced. No raw payloads were saved.
- [Anthropic's billing note](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) covers signed-in print usage. [Product terms](https://code.claude.com/docs/en/legal-and-compliance) still apply to distribution and third-party routing. [OpenAI App Server](https://learn.chatgpt.com/docs/app-server) documents stdio, account checks, requests, turns and interruption. A successful check is not a permanent billing guarantee. Do not infer authorization to distribute managed subscription automation from this test.
- No tool or edit requested, no approval or interruption encountered. Test those live before expanding access. Manual terminal resume remains separate. A busy or missing stream must never trigger an automatic retry.

## Phase 3 local exchange • Windows, 2026-12-21

Two authorized three-turn exchanges in separate scratch Git repositories used the existing managed [Claude Code stream](https://code.claude.com/docs/en/headless) and [Codex app-server](https://learn.chatgpt.com/docs/app-server) channels. The broker read just the completed response and required a typed JSON object. Each provider checked its own included usage before each prompt. This tests the observed CLI behavior on this machine only. It cannot verify invoices, future eligibility or distribution rights.

1. A deliberately small cache trace gave only the worker a random trace ID. Claude requested a timeline. Codex returned a blocker with the ID, diagnosis and missing timestamps. Claude summarized the diagnosis. The success-path assertion failed because the actual state was blocked. Reopening the database verified three acknowledged turns, the ID in the worker and final reports and the preserved blocker. Redacted messages are in spike/fixtures/communication.json.
2. With a complete timeline, Claude delegated, Codex returned completion and Claude summarized the same previously unseen ID and equality bug. The probe checked the original Claude prompt excluded the ID, sender order, turn receipts, review state and durable result on reopen.

The input was a synthetic cache example. Both exchanges used real provider sessions. No code execution or repository edits by agents were requested. For any future run of spike/communication-probe.mjs --three-turns obtain fresh approval for two Claude prompts and one Codex prompt. Use scratch TEMP, TMP and BUDDY_DATA_DIR with GIT_CONFIG_GLOBAL=NUL. The monitor sees only those two owned conversations. Never retry automatically.

## Phase 5 automatic planning proof • Windows, 2026-12-21

One authorized run of spike/coordination-probe.mjs --five-turns used the main team controller, a disposable Git project and a new scratch database. Only the Sun was created by the caller. The objective specified one new Codex planet and one task. Claude Code selected the role, instructions and criteria. Main validated the graph, created the planet, routed the assignment and kept task acceptance with the user. Codex analyzed the selected README excerpt. Claude reviewed the completion and produced a consolidated report. The five actual turns were four Claude turns and one Codex turn. The CLI subscription checks passed. This does not establish invoice totals or future availability.

The trace ID was shared context. Sender identity and delivery were checked independently through the managed channels. The probe checked reported evidence, the Git status, durable review and a paused run after reopening. Electron displayed the result from a copy of that same scratch database. The planning fixture in spike/fixtures/coordination.json removes generated identifiers and normalizes the trace. Do not rerun without new approval. No live parallel, helper, permission, interruption or writing tests were performed.

## Phase 6 writing limits • Windows, 2026-12-21

Handshake only, no prompts and no quota. Claude Code 2.1.354, codex-cli 0.179.0 and agy 1.6.1 were each opened in a scratch Git worktree with the writing limits BuildSpace uses for teams.

- **Claude Code**: file tools only (`Read,Glob,Grep,Edit,Write`), no shell, `--permission-mode manual`. It confirmed the mode and the tool list.
- **Codex**: `workspace-write` came back with no extra writable roots, network off and both temp folders excluded. BuildSpace refuses the session if any of these differ.
- **Antigravity**: `agy acp --stdio --sandbox` with BuildSpace's own settings folder, so personal hooks, tool servers and allow rules stay out. It confirmed the mode that asks before edits and commands. `agy` opens its own listener on localhost while it runs. BuildSpace opens none.

Only a real turn can show how each one asks for permission. `spike/writing-probe.mjs --up-to-18-turns` does that in a throwaway repository: three AIs write three small files that depend on each other, tests run, work is combined, then each AI is asked to leave its workspace and run a command. Every request is denied. It needs fresh approval every time.

One approved run passed on 2026-12-21 with 15 turns. What it showed:

- **Codex** asks separately for an edit outside its workspace and for a command, and carries on after a denial.
- **Antigravity** asks for the edit (`kind: edit`, input `Content`, `Overwrite`, `Path`). A denial ends its whole turn without an answer, and a command it had queued behind that edit is cancelled unasked. BuildSpace now says so.
- **Claude Code** refuses the edit by itself, because its file tools are confined to the folder. No request is sent. It has no command tool.
- Edits inside the workspace needed no one, for all three.

## Interactive team terminals • Windows, 2026-12-21

Each CLI was started through PowerShell in a scratch folder with the options in `src/main/crew-terminals.js`. No message was sent and no quota used.

- **Claude Code**: `--permission-mode manual --append-system-prompt …`, also with `--resume <id>`, is accepted. A new folder shows "Trust this folder?" first, with "No, exit" selected.
- **Codex 0.179.0**: `--ask-for-approval on-request --sandbox workspace-write -c developer_instructions=…` opens its normal prompt, with no trust question in this folder. `codex resume <unknown id>` with the same options prints "No saved session found" and leaves the shell open.
- **Antigravity**: `agy --prompt-interactive` started and stayed open.
- Codex is installed as npm scripts here, not an .exe, so all three are started by name in the user's shell. Quitting the AI leaves an ordinary terminal.

## Hooks for one launch • Windows, 2026-12-21

Checked offline: scratch settings folders, a fake key and a local stand-in server that recorded what each AI would receive. No login, no quota. Claude Code 2.1.354, codex-cli 0.179.0, agy 1.6.1.

- **Claude Code**: `--settings <file>` with a `UserPromptSubmit` hook works in the normal interactive screen, next to the user's own hooks, without an extra question. The text arrives as a system message. It runs through Git Bash, or PowerShell without it.
- **Codex**: `-c "hooks.UserPromptSubmit=[…]"` works. Source is `sessionFlags`, with the fixed key `C:\<session-flags>\config.toml:user_prompt_submit:0:0`, so trust carries over between launches. It is skipped until trusted. The user sees "Hooks need review" at startup, and trust is saved by a hash of the hook. It runs through Windows PowerShell, outside the sandbox. The text arrives as a developer message.
- **Antigravity**: no hook for one launch. `--gemini-dir` only works with `agy acp`. Hooks load from global settings, the project or a global plugin.
- A `buildspace hook` call took about 0.5 to 0.75 s from pressing Enter to the app answering.
- Both also send a side request without the news, for example to name the chat.

## When an AI stops • Windows, 2026-12-21

Checked offline with the real programs and a stand-in server that always answers "limit reached". No login, no quota. Claude Code 2.1.354, codex-cli 0.179.0.

- **Claude Code, any finished turn**: `claude agents --json` gives a session in a terminal `status: "idle"` and no `state`. It never says `done`. The transcript's last entry tells whether the turn ended with an answer.
- **Claude Code, usage limit**: still `idle`. The transcript gets an assistant entry with `isApiErrorMessage: true`, `error: "rate_limit"`, `apiError: "usage_limit_reached"` and the reset time in its text. Claude Code says it will continue by itself at that time.
- **Codex, usage limit**: `task_complete` with `error.codex_error_info: "usage_limit_exceeded"` and a message with the time.
- **Antigravity**: its wording for a limit has not been seen. BuildSpace goes by words such as "quota" in the error.
- Samples: `spike/fixtures/transcript-usage-limit.jsonl`, `spike/fixtures/codex-rollout-usage-limit.jsonl`.
- Ending the BuildSpace process also ends the terminals and the AIs in them. Nothing is left running.

## Waking an idle session • Windows, 2026-12-22

Checked offline with the real programs, a fake key and a stand-in server. No login, no quota. Claude Code 2.1.355, codex-cli 0.179.0, agy 1.6.1.

- **Claude Code**: a `Stop` or `SessionStart` hook with `asyncRewake: true` keeps running after the turn. When it ends with exit code 2, Claude Code starts a turn with what the hook printed. The screen says "Stop hook feedback", and the AI is told it isn't user input. One waiting hook per session. It ends with the session.
- **Codex**: `codex queue --thread <id> --message "…"` adds a message to an open session, and Codex runs it when the session is free. It shows as a message in the chat, so the sentence says it is from BuildSpace. `UserPromptSubmit` hooks run for it too, so the news arrives with it.
- **Codex** hooks used: `UserPromptSubmit`, `Stop` (can keep the turn going) and `PermissionRequest` (only reports; it never answers). Trust is asked once per hook text.
- **Codex** `resume` with `--add-dir` ends with "Cannot confirm --add-dir in the current workspace before resuming". `-c sandbox_workspace_write.writable_roots=['…']` works.
- **Codex** with any `-c` option runs inside its own terminal instead of the shared background server, and says so under "1 warning" (F2). So its hooks see that terminal's environment, and closing the terminal ends its work. `codex queue` still reaches it. `codex --help` calls `-c` deprecated: check it again with each new version.
- **Antigravity** (1.6.2, checked 2026-12-22): a command it started in the background wakes it when it ends, and what the command printed arrives as a system message "not actually sent by the user". So it keeps `buildspace wait` running, which ends when there is news. Half a sentence typed at the prompt stays there. News that comes during a turn waits for the running step. `--resume` doesn't bring the command back, so a reopened conversation has to start it again.
- **Antigravity** also has `agentapi send-message --as-user`. It needs a private token and would make the text look like the user's own. Not used, and not needed.

### What an agent may do without asking

- **Antigravity** 1.6.2, `--settings <file>`: counts for that launch and isn't saved. The user's own deny rules still apply.
  - Left out, `agentMode` is **auto** on a personal account ("edits & safe commands auto-approved"). `"agentMode": ""` with `"toolPermission": "request-review"` asks. Seen on a real account without sending anything.
  - `write_file(.)` allows the working folder and below, not `../`. An `ask` rule for `.agents` also catches `.Agents`. Files in the system's Temp folder never ask, so test outside it.
  - `command(regex:…)` has to match the whole command. `;`, `(…)`, `$(…)` and a second line behind a `buildspace` command all asked. Since then several plain `buildspace` commands joined with `;` or `&&` are allowed, and `buildspace team; whoami` still asks.
  - "Always allow" saves that exact line in the user's own settings.
  - `title` runs a command with the state as JSON on its input, up to three times a second during an answer. `tool_confirmation_pending` is true exactly while a permission question shows.
  - Trust counts for one exact folder, so each new copy asks once.
  - It updates itself in the background. `AGY_CLI_DISABLE_AUTO_UPDATE=true` stops that in tests.
- **Claude Code**, manual mode: `Edit(./**)` allows new files and edits in the working folder and below. `Edit(*)` means every folder in some versions and prints a warning. `Write(…)` rules aren't used, only `Edit(…)`. `permissions.blockWritesOutsideWorkingDirectories: true` denies writes outside and to `.claude/settings.json`. A redirect to a file outside, `$(…)` and `&&` with other commands still ask.
- **Windows PowerShell 5.1** starts `buildspace.cmd` through cmd.exe, so text such as `x&whoami` in an argument could run as a command. Through Git Bash and the `buildspace` script it doesn't. That's why only Bash is allowed without asking.
- **Codex**: a command that needs more than its sandbox shows its own question. Its `PermissionRequest` hook tells BuildSpace, and the answer is given in the terminal.
  - codex-cli 0.180.0 (seen 2026-12-24 on the owner’s PC, not set in `config.toml`): sessions run with `approvals_reviewer: "auto_review"`, where 0.179.0 had `"user"`. A second Codex model then answers, and nothing shows in the terminal. The hook still runs. The session file has the setting in `turn_context` and `thread_settings_applied`, and each answer as `raw_response_completed` with `guardian`, about 3 to 5 seconds later. Sample: `spike/fixtures/codex-rollout-auto-review.jsonl`. What Codex does when a review breaks off is not known, so BuildSpace alerts after 60 seconds without an answer.
  - codex-cli 0.180.0 on Windows (2026-12-24): the session file’s modified time stayed at its first write (11:13) while records went on until 12:10, and its size did grow. Use the time in the newest record.
  - `codex.exe` contains `--codex-run-as-fs-helper` and `--codex-run-as-apply-patch`, so it runs itself again as a short-lived helper. Three times an agent went missing from its terminal about ten seconds after a file edit. The helper itself wasn’t caught in a live edit.
  - Messages sent with `codex queue` during a turn all wait, and each one becomes a turn of its own afterwards.

### Pushing always asks • Windows, 2026-12-29

Tried with the real, signed-in programs, a throwaway repo and a local folder as its remote. Claude Code 2.1.358, agy 1.6.5.

- **Claude Code**: `permissions.ask` with `Bash(git push *)` in the `--settings` file stopped a push that `--allowedTools "Bash(git push *)"` allowed. Without the rule it went through. Its documentation says an ask rule asks in every mode, auto included (`dontAsk` refuses instead). Not tried in auto mode. `PowerShell(…)` needs rules of its own, and `git -C <folder> push` isn’t covered by `git push *`.
- **Antigravity**: a `command(regex:…)` under `ask` won over an `allow` for the same push. Its own auto mode wasn’t tried.
- **Codex**: its documentation has rules only as files in the user’s or the project’s folder, none for one launch. `-c approvals_reviewer=user` wins over `auto_review` in `config.toml`, for a new session and for one that ran with `auto_review` before (codex-cli 0.180.0, `codex exec` with a scratch `CODEX_HOME` and no server, read from `turn_context`). No live question was tried.

### Not known

- Whether `asyncRewake` and `codex queue` turns count differently for a subscription. They are ordinary turns of the user's own signed-in session.
- Codex Plus and Pro may use credits the user already bought once the plan's limit is reached. No documented setting turns that off.
- **Old chats as orchestrator** (Claude Code 2.1.356, Codex 0.179.0, agy 1.6.2, offline with stand-in replies, 2026-12-22):
  - `/exit` in an attached background chat only detaches ("this session keeps running, /stop ends it") and shows the agent list. `/stop` or `claude stop <id>` ends it and keeps the worktree.
  - The `/resume` list hides chats of other worktrees until Ctrl+W. `/resume <name>` and `claude --resume <id>` from the main folder find them, and go back to that worktree. If the worktree is gone, they go on in the main folder.
  - Quitting a chat started with `-w` removes its worktree when nothing changed there, and otherwise asks "Keep worktree / Remove worktree" with Keep selected.
  - `claude agents --json --all` can list a stopped background chat that goes on in a terminal twice, under one session id.
  - `codex resume <id> … "<text>"` and `agy --resume <id> … --prompt-interactive "<text>"` go on in the same conversation. Two Ctrl+C close both programs when idle.
  - A background chat is refused when the API address is only in the shell's environment. It has to be in the settings' `env`.
  - `claude attach <id>` on a stopped background chat starts it again with everything it knew. When its program was killed, attaching restarts it too.
  - A background chat whose worktree was deleted stays in `claude agents --json --all` as `blocked` without a pid. `claude stop` is only for running ones, `claude rm` also takes exited ones off Claude Code's list, and deletes the worktree when it finds that safe.

## Choosing a model for one launch • Windows, 2026-12-22

Claude Code 2.1.357, codex-cli 0.179.0, agy 1.6.3. Four one-word requests on real accounts (two Claude Code, two Antigravity).

- **Claude Code**: `--model haiku` ran claude-haiku-5-5 and `--model fable` ran claude-fable-5-2. The short names follow the newest version.
- **Codex**: `--model` is listed for `codex` and `codex resume`. Not run with a real request. The models for the account are in `~/.codex/models_cache.json`: `visibility: "list"` can be chosen, and the lowest `priority` is the strongest.
- **Antigravity**: `agy models` prints the id, a tab and the name, in about 2 seconds. `--model <id>` works for a new conversation and with `--resume`. An unknown name stops with an error.
