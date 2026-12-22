# BuildSpace: conventions

(Called "Project Buddy" until 2026-11-29. The repo folder and the internal `BUDDY_*` env switches / `window.buddy` bridge keep the old name.)

A desktop workspace for coding from the terminal across projects: terminals, files and git changes per project, for any CLI tool. Claude Code, Codex and Antigravity are optional. Missing providers are normal. Shared publicly: Windows first, then Mac.

## Scope
- **Windows 11, with macOS support being added** (owner asked 2026-12-08; most of the people it's shared with use Macs). No packaged installers (the one-line `install.ps1` just runs the steps below), signing, auto-update, or Linux. Use `path`/`os` helpers instead of hard-coded paths.
- Anything that differs between Windows and macOS goes in `src/main/platform.js`, as a function that takes the platform as an argument, with a test for both. No `process.platform` checks scattered elsewhere. The Mac side is written on Windows and can't be run here: list what still needs a real Mac in STATUS.md, and never describe Mac behaviour as verified until someone has run it.
- Electron app. The main process (Node) owns all process launching, SQLite and file access. The renderer is UI only, talking to main over IPC through a preload bridge (`contextIsolation: true`, `nodeIntegration: false`).
- See SPIKE.md for version-specific Claude Code and Codex observations. Re-verify before relying on anything not in it.

## Session model
- "New terminal" = a plain PowerShell (node-pty; on a Mac, the login shell) in the project folder, with `childEnv()`. The owner types `claude`, `codex`, etc. themselves (decided 2026-12-02 so the app isn't tied to one AI tool). It dies with its tab or the app, so closing either asks first. Plain terminals are never evicted for tab room.
- Background Claude agents (`claude --bg`, own worktree) are still monitored, and their tab is `claude.exe attach <id>`. Closing that tab kills only the attach process. The `session:new` / trust code that started them from the app is kept, but nothing in the UI calls it now.
- **Closing a chat** (owner, 2026-12-22: closing must really close): every listed chat has a ✕ that ends it if it runs in the background and takes it off the list (`src/main/closed-chats.js`, saved under `chats.closed`). It never deletes a conversation, worktree or branch, so don't use `claude rm` for it. A closed chat stays in Session history and comes back by itself when it runs or says something again. The ✕ on a background chat's tab asks whether to close the chat or only the tab.
- "Keep running after I close" (called "Move to background" until 2026-12-07; internally still `shell:to-background`): a `claude` running in a plain terminal (matched by parent pid, `src/main/shell-claude.js`) is ended, then continued with `claude --bg --resume <sessionId> --permission-mode manual` (SPIKE.md #12). It then has no worktree of its own.
- Monitoring = poll `claude agents --json --all` every ~2 s. Match projects and workspaces locally. Hooks are optional extras.
- Amber ("needs you") = `blocked`, OR `done` and not marked reviewed.
- combined.js polls optional adapters and routes readTranscript, listSubagents, attachSpec, stop and remove. session-capabilities.js gates actions. Claude Code owns the legacy start/trust path and user-triggered background quick replies. Never send replies to permission prompts.
- Codex and Antigravity observe local activity and offer explicit visible resume where supported. Reuse the original terminal when possible. Closing a view may leave provider work running. Never assume persistence. Keep direct session access, history, ordinary terminals and independent workspaces usable without a lead.

## Teams are terminals (owner, 2026-12-21, extended in Phase 7.5)
- The orchestrator is a normal interactive AI session in its own terminal, in the project folder, and it is the project's main chat. Agents and subagents are the same, each in its own terminal and its own worktree. No task board, objective form or budget fields: plans and progress live in the conversation. The only controls are one small menu beside the project's name (`src/renderer/team-menu.js`), a card to approve a plan, and **Take control** on an agent.
- **Modes** (owner, 2026-12-22): Manual, Approval-based (default) and Autonomous per project, saved in `crew_rules`. `src/main/crew-work.js` checks the mode, pause, stop and takeover for every request and again right before anything starts. Only a click in the window changes them. No mode lets an AI merge, discard, push, deploy, pay, answer a permission question or change its own limits.
- `buildspace` (`src/cli/`) is the only way an AI asks BuildSpace for anything. `buildspace help` lists the commands and `crew-rules.js` says who may use which. It works through files in a private folder per terminal (`src/main/link.js`). The folder says who is asking, never the request. No listener, port or pipe.
- Only fixed sentences go on a command line (`src/main/crew-terminals.js`). Names, tasks and anything else an AI wrote travel through `buildspace brief` and messages.
- **Tasks** (`crew-work.js`, tables `crew_goals`, `crew_tasks`, `crew_asks`, `crew_mail`, `crew_log`): the AI proposes, the app decides whether a change of state is allowed (`states` in `crew-rules.js`). Finished means reported with `buildspace done`, saved as a commit, tested if there are test commands, and accepted by whoever handed it out. A quiet terminal never counts as finished. A task starts only when everything it waits for is accepted and really in its copy.
- **Messages** (`crew-mail.js`): saved first, then delivered by hook, wake-up or command, and marked read only when the AI has shown that it got them. What an AI wrote is quoted line by line (`quote`), so it can't pass for the user or BuildSpace. Orders for ended tasks are dropped, and orders are held back while the team is paused.
- **Waking**: Claude Code through its own waiting hook (`asyncRewake`), Codex through `codex queue`, Antigravity by the end of a `buildspace wait` it keeps running in the background. Never type into a terminal to wake anyone. Only work from an approved plan wakes someone. Never while the user types there, during a permission question or during a turn.
- An agent reads only its own subagents' reports and changes, but sees who works on what and which files they touch. Subagents can't open anyone. Questions go up one level at a time: subagent, agent, orchestrator, user. Reports are passed on as information, never as instructions.
- Hooks are passed for that one launch only (`crew-terminals.js`): Claude Code in a settings file, Codex as three `-c hooks.…` values. Antigravity can't take one, so its settings file for that launch (`src/main/adapters/antigravity/terminal-settings.js`) has a title command that only looks at whether a permission question shows (`src/cli/asking`). Never write hooks into the user's settings or projects, and never use Codex's option to skip hook trust. A hook never reads or passes on the user's message and always lets it through. Changing the text of a Codex hook makes Codex ask every user again.
- An agent with an approved task may edit its own copy without asking: Claude Code gets `Edit(./**)` and `Bash(buildspace *)` with writes outside its folder blocked, Codex its workspace sandbox, Antigravity `write_file(.)` and plain `buildspace` commands, matched by one strict pattern. Antigravity must never start without that file, because it would run in its own auto mode. Only `buildspace` through Bash is allowed, because a `.cmd` file started from PowerShell passes its arguments through cmd.exe. `codex resume` refuses `--add-dir`, so its request folder is a setting there.
- **After a restart** the team is paused and nothing starts by itself. **Resume** opens the same conversations again and drops orders that no longer make sense.
- **Room** (`src/main/resources.js`): no fixed number of agents. New ones wait in line when memory, disk or processor run short, and the team pauses for the user when it opens agents unusually fast.
- A copy an AI writes in is marked `ai`, and repository hooks never run for its commits. Only the user merges, through **Review** on the agent's row.
- **A chat the user already had can become the orchestrator** (`src/main/lead-chats.js`, owner 2026-12-22): only on their click, only when it's idle, and never somebody's agent. It's closed first, so a conversation is never open twice. A Claude Code chat with its own worktree is ended directly, because quitting it normally can remove that worktree. The user's other chats are seen and heard, but the orchestrator can't give them work.
- **New agent** is the main button and always means its own copy and branch. **New terminal** is an ordinary shell in the main folder. Say "copy" or "own branch" to the user, not "workspace". An AI started in the main folder while another works there gets a warning (owner, 2026-12-21).
- **Clashes** (`src/main/clash.js`): copies are test-merged in a temporary object folder, unsaved work included. It must never change a file, index, ref or the repository's objects. A clash with the project's branch blocks merging. The agent solves it in its own copy.
- **Large projects**: the comparison remembers answers about fixed commits, so keep its throwaway commits repeatable (`asIs`). New files by the thousand (`src/main/bulk.js`) aren't compared, and **Review** asks about them first. **Ignore** only writes `.gitignore` in that copy, on the user's click. Read anything an agent may have committed with `gitStream`, never in one piece.
- **Solve** only types a fixed request into that agent's terminal, without Enter, and only when its session is idle and showing no question. File names that aren't plain are left out of it.
- **Interrupted work** (`src/main/mend.js`): making, merging or removing a copy leaves a note first (`workspaces.step`). A copy with a note is never reviewed, compared or merged as work, because its missing files would look like deletions. BuildSpace finishes or undoes the step by itself only when every file is in Git. Otherwise **Review** explains it and the user decides.
- Claude Code reports a session in a terminal as idle, never done. `repliedAt` and `error` from its transcript say whether its turn finished or stopped. Test news to the orchestrator from the provider's own output, not from filled-in rows.
- The orchestrator plans first but may write code (owner: don't restrict it too hard). Spotting clashes and changes that merge cleanly but break each other is its job, and its brief says how.
- Changes to tests, packages or AI instructions don't stop a terminal team. They are pointed out to the orchestrator and in **Review**, because only the user merges.
- The earlier panel-driven engine (`src/main/team.js`, `src/main/orchestration/`, the managed adapters) is kept with its tests and saved data, but nothing in the UI starts it. The rules below that mention plans, the inbox, modes, test commands and combined work apply to it.

## Orchestration
- Follow ORCHESTRATION_ROADMAP.md. Manual by default. Only real sessions and relationships. One active orchestrator per project, agents under it, subagents under agents (saved internally as `sun`, `planet`, `moon`). Never show the user the internal names (the terminal team saves the shown names). Distinguish native helpers. No recursive spawning. Never infer control from observation.
- The lead proposes. Main enforces project, run, workspace, actor, role, permissions, transitions, DAG, delivery, resource limits and audit. Use versioned local migrations. No agent-supplied identity or approvals. User intervention takes priority. Only the user releases manual control. Reconcile before resuming, never replay stale instructions or reverse cancellation.
- Future managed Codex execution is authorized under these safeguards. Require verified provider capabilities and supported subscription usage before enabling any managed integration. Preserve monitoring fallback. Never inject commands into arbitrary terminals or retrieve hidden reasoning. Continuous mode requires explicit opt-in, scope, evidence, limits and stopping conditions. Protect policy, evaluation and oversight from agents.
- **Claude Code, Codex and Antigravity are equals** (owner, 2026-12-21). Any of them can be the orchestrator, an agent or a subagent: they are there for different perspectives, not fixed jobs. Handoffs never depend on the provider. A review by a different AI is a preference, never a requirement.
- **Agents write code** (owner, 2026-12-21). Approving a plan lets each editing agent change files freely, but only inside its own BuildSpace worktree, and only after the provider confirms its limits. Everything else waits in the permission inbox, where only the user decides. The orchestrator may advise.
- BuildSpace makes the commits, never the agents, and pauses an agent that touched Git settings, AI-tool settings or anything else outside its limits. Repository hooks don't run for agent work.
- The user's saved test commands run by themselves in both team modes, only in team worktrees, with API keys removed and a time limit. Agents can't change them. In Autonomous, work that passes the tests and the orchestrator's review moves on and the user is alerted. Work that changes how tests run, what gets installed or what AI tools are told waits for the user.
- Accepted work is combined in a separate workspace. Only the user's click merges it into their own branch.

## Security (non-negotiable)
- No network listeners, BuildSpace accounts, telemetry or outbound calls by BuildSpace. Provider CLIs may use their own official authenticated services. (An optional Anthropic API summaries feature was removed on purpose; don't add API usage back.)
- Never pass `--dangerously-skip-permissions`, `bypassPermissions`, `auto` or `acceptEdits` to sessions. Always use `--permission-mode manual` for Claude managed launches and equivalent human approval safeguards for other providers.
- Never delete a worktree or branch with work in it without an explicit confirmation from the owner.
- Never commit secrets.
- Never extract tokens, silently switch billing or read provider credential files including ~/.codex/auth.json and Claude Code's internal key/credential files (`~/.claude/sessions/*.key`, `.credentials.json`).
- When launching `claude` from the app, **remove `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` from the child's environment** (`childEnv`), so sessions use the Claude Code login (subscription) and a stray key can't switch them to API billing.
- The renderer has a strict CSP: no inline scripts or `style="…"` attributes. Set styles via `el.style`. Build DOM with `textContent` only, never `innerHTML`, because transcript text is untrusted.

## Code
- Plain JavaScript (ES modules) unless there's a clear reason otherwise. Keep dependencies few.
- Anything that parses provider output (agents JSON, `--bg` stdout, transcripts) lives in its own module, is tolerant of unknown or missing fields, and has tests using real samples from `spike/fixtures/`.
- Ask before any global install.

## Destructive actions
- Merge, discard, stop, git init and first commit all go through an in-app confirm card (`src/renderer/modal.js`). Never use native dialogs, and never act without a click.
- Discard needs the agent or workspace name typed. Focus never starts on a danger button.
- A conflicting merge must be aborted so the project branch is unchanged. Covered by `test/git.test.js`.
- The main process only runs git setup steps on folders picked in the dialog, and only on sessions/projects it knows.
- Edits in Files save by themselves a second after typing stops (`src/renderer/autosave.js`), and on leaving the file or closing. A save that happens by itself never asks and never replaces a file that changed on disk: it waits for the user's choice.
- The Files editor saves through `files.writeFile` only: existing UTF-8 text files inside the project (or an agent's worktree), never inside `.git`, never creating files, and never over a file that changed on disk without the owner choosing to. Unsaved edits are never dropped without a confirm card (tab close, switching copy or project, closing the app).

## Running
- `npm start` runs the app; `npm test` runs the tests (Node's built-in runner).
- SQLite uses the built-in `node:sqlite`, which works in Electron 45.
- npm blocks package install scripts unless approved in `allowScripts` (package.json). node-pty's is declined (it ships prebuilt binaries). Electron 45 downloads its binary on first `require('electron')`, not at install, so scripts get its path via `electronPath()` (scripts/app-running.mjs), never by hard-coding `dist\electron.exe`.
- For UI checks without touching real data: `BUDDY_DATA_DIR=<scratch> BUDDY_CAPTURE=<out.png> [BUDDY_CAPTURE_JS=…] electron .`
  - If the capture hangs (another window covers it), add `--disable-features=CalculateNativeWinOcclusion`.
  - When launching from a Claude Code session, unset `CODEX*`, `CLAUDE*` and `TERM_PROGRAM*` first.

## Installed app
- `npm run install-app` / `npm run uninstall-app` (scripts/). Per-user, no admin. Re-run install-app after code changes, with the app closed.
- **Mac** (`scripts/mac-app.mjs`, one-line `install.sh`): Electron.app is copied with `ditto`, its program renamed to `BuildSpace` (so `app.isPackaged` is true and the developer switches are off), `Info.plist` edited with `plutil`, our files put in `Contents/Resources/app`, then the bundle is signed again ad hoc (`codesign --force --deep --sign -`) and placed in `~/Applications`. No packaging tools, no Apple developer account, and never strip the quarantine mark from anything. Only a bundle whose `Info.plist` has our app ID is ever replaced or removed.
- **Never modify `electron.exe`** (no rcedit, no packaging tools that embed icons or version info). Smart App Control is on and blocks the rewritten, unknown exe. Copy it unchanged and rename it; the icon goes on the shortcuts.
- The data folder is pinned to `%APPDATA%\BuildSpace` (`src/main/app-identity.js`). On first start the app moves an old `%APPDATA%\project-buddy` folder there (`migrateLegacyData`). Don't change the name again without a migration like that, or saved projects will seem to vanish.
- The app ID `com.personal.buildspace` must match between `main.js` and the shortcuts (both use `APP_ID`). install-app removes any other Start-menu/desktop shortcut pointing at the app (old names, a stray "Electron" one), since Windows search shows those instead.

## Testing boundaries
- Test only with throwaway repos in %TEMP% and `BUDDY_DATA_DIR` pointing at a scratch folder. Never launch test or screenshot runs against the real data folder or the owner's real projects.

## Workflow
- Phased work. Stop after each phase for review; update ORCHESTRATION_ROADMAP.md and STATUS.md (a local notes file, kept out of git on purpose: see `.git/info/exclude`).
- Commit at meaningful checkpoints, not every edit.
