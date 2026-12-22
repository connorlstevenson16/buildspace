# BuildSpace

A desktop workspace for developers who work from the terminal. Every project gets its own terminals, file browser and editor, and view of what's changed in git, all in one window. Use whatever command-line tools you like: git, npm, test runners, AI coding tools, or plain commands.

Your projects show up as galaxies on one screen, so you can see all of them at a glance and jump between them.

**Windows only for now** (tested on Windows 11). Mac support is planned.

## What it does

- **All your projects in one window.** Add a folder and it becomes a project with its own terminals and files. `Ctrl+1` to `Ctrl+9` switch between them.
- **Terminals inside the app.** `Ctrl+N` opens a PowerShell in the project folder. Open as many as you need, in tabs, and run anything there.
- **Browse and edit files** (`Ctrl+Shift+E`) in VS Code's editor. `Ctrl+S` saves. It's for quick edits: you get syntax colours but no autocomplete or error checking. If something else changes a file while you're editing it, you're asked before anything is overwritten.
- **See what's changed.** Files you've changed since your last commit are marked and listed at the top of the file browser.
- **Git setup for new folders.** If a folder isn't a git repo yet, the app offers to set one up, asking at each step.
- **Works offline and stays private.** BuildSpace makes no internet connections of its own. Your terminals have normal internet access.

BuildSpace also offers optional session tracking for [Claude Code](#optional-claude-code-session-tracking) and [Codex](#optional-codex-session-tracking).

## What you need

| | |
|---|---|
| Windows 11 | Tested on standard (x64) PCs. Windows 10 and ARM PCs should work but haven't been tested yet. |
| or a Mac | **New and not tested on a real Mac yet.** If you try it, please open an issue with what happened, working or not. |
| [Node.js](https://nodejs.org) 22 or newer | Only used to install the app. The LTS version is fine. |
| [Git](https://git-scm.com/download/win) | Projects need to be git repos. The app can set one up for you. |

## Install

### Windows

Paste this one line into PowerShell:

```powershell
irm https://raw.githubusercontent.com/connorlstevenson16/buildspace/main/install.ps1 | iex
```

It checks for Git and Node.js (and offers to install whichever is missing, asking first), downloads BuildSpace to `%LOCALAPPDATA%\BuildSpace-source`, and installs it. You can [read the script](install.ps1) before running it; it's short.

That puts BuildSpace in your Start menu and on your desktop. It installs just for you (no admin rights) into `%LOCALAPPDATA%\Programs\BuildSpace`.

**To update:** close BuildSpace and run the same line again. BuildSpace never updates itself.

**To uninstall:** in PowerShell, `cd "$env:LOCALAPPDATA\BuildSpace-source"` then `npm.cmd run uninstall-app`. Afterwards you can delete that folder. Your projects list and settings stay in `%APPDATA%\BuildSpace`; delete that folder too if you want them gone.

### Mac (new, not yet tested on a real Mac)

Paste this one line into Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/connorlstevenson16/buildspace/main/install.sh | bash
```

It checks for Git and Node.js (and says how to get whichever is missing), downloads BuildSpace to `~/Library/Application Support/BuildSpace-source`, builds `BuildSpace.app` on your Mac and puts it in your own Applications folder (`~/Applications`; no password needed). You can [read the script](install.sh) before running it; it's short.

Open it from Spotlight (Cmd+Space) or Launchpad. The app is built on your Mac from Electron's official copy and signed for your Mac only, so there's no "unidentified developer" warning to click through and nothing to pay Apple for.

**To update:** quit BuildSpace and run the same line again.

**To uninstall:** in Terminal, `cd ~/Library/Application\ Support/BuildSpace-source && npm run uninstall-app`. Afterwards you can delete that folder. Your projects list and settings stay in `~/Library/Application Support/BuildSpace`.

On a Mac the app's shortcuts use Cmd where this page says Ctrl (Ctrl+Tab stays Ctrl+Tab).

### Or install by hand

These steps are the same on Windows and Mac.

```powershell
git clone https://github.com/connorlstevenson16/buildspace.git
cd buildspace
npm install
npm run install-app
```

To update a by-hand install: close BuildSpace, then in the `buildspace` folder run `git pull`, `npm install` and `npm run install-app` again. To uninstall it: `npm run uninstall-app`.

To run it without installing (handy when changing the code): `npm start`.

## Getting started

If Git is missing, BuildSpace shows a setup card with the command that installs it. Once you've run it, the card goes away by itself.

1. Open BuildSpace and click **Add project**. Pick a project folder.
   - If it isn't a git repo yet, or has no commits, the app offers to set that up. Each step asks first. Files that look like secrets (`.env`, keys…) are kept out of the first commit and listed for you.
2. Press `Ctrl+N` for a terminal in that folder and use whatever tools you like.
3. Press `Ctrl+Shift+E` to browse and edit the project's files.

The **?** button at the bottom of the window lists every keyboard shortcut.

## Privacy and safety

- **No network.** BuildSpace makes no internet connections of its own: no accounts, no telemetry, no analytics, no update checks. Your projects list and settings stay on your PC.
- **Nothing destructive without a click.** Git setup, closing terminals and anything that could lose work all ask first, inside the app.
- **Saving is limited to your project.** The editor can only save over existing text files inside the project you opened, and never inside its `.git` folder.
- **Only add folders you trust**, as you would when opening them in an editor. Committing runs a project's own git hooks, as git always does.

## Optional: Claude Code session tracking

Everything above works with no AI tool installed. If you happen to use [Claude Code](https://claude.com/claude-code) (2.1.334 or newer; check with `claude --version`), BuildSpace also keeps an eye on its sessions in the projects you've added. Without it, none of this appears and nothing is reported as missing.

- **See every session at once.** Agents show as stars around their project, coloured by what they're doing: working, waiting for you, finished, failed. Amber means one needs you. Click an agent for a plain-English timeline of what it did.
- **It just shows up.** A `claude` you run in a BuildSpace terminal appears straight away, and so do background agents started with `claude --bg`.
- **Keep running after I close.** A `claude` running in one of your terminals normally ends when you close the app. One click turns it into a background agent that keeps going, with the same conversation.
- **Desktop alerts** when an agent starts waiting for you, finishes or fails (by default only when the app isn't in front).
- **Quick reply** to an agent that's waiting, without opening its terminal.
- **Review & merge.** For an agent that worked in its own copy of the project (a git worktree), see what it changed, then merge it into your branch or throw it away. A merge that would clash is cancelled and your branch is left exactly as it was. Discarding an agent's work asks you to type its name.

Safety rules for these features:

- **Never auto-approves.** The app always uses Claude Code's manual permission mode and never answers permission prompts for you: you review those in the terminal.
- **Your Claude login, not API billing.** Sessions started from the app never get `ANTHROPIC_API_KEY`, so they use your Claude Code login rather than pay-per-use API credit.

## Working in isolation

Choose **New workspace** under **Workspaces** in a Git project. Give it a name and BuildSpace opens a terminal in a separate Git worktree beside the project folder. The copy starts at the current branch’s last commit. Uncommitted changes in the project stay there. Type `claude`, `codex` or any shell command yourself.

- **Terminal** opens a shell in that copy. Closing a tab leaves the workspace available for later.
- **Files** opens the copy for editing and shows changes from the workspace branch and local edits.
- **Review** shows changed paths, a limited preview and the original target branch. Finish active sessions, close workspace terminals and save editor changes first. Keep the project folder clean and on the original branch.

Confirming a merge commits listed local edits on the workspace branch before merging. If Git reports conflicts, BuildSpace aborts the merge and keeps the workspace for you to resolve them. After a successful merge it removes the worktree and its generated `buildspace/…` branch when safe. Ignored files stay out of the commit and keep the workspace on disk.

**Discard** requires typing the workspace name. It removes the copy, including ignored files and uncommitted edits, and deletes its branch. Use **Keep workspace** to leave everything in place.

## Finding a session

Claude Code and Codex sessions show the task name above the provider and status. Select a sidebar row to go to its terminal when available. Select an agent for details. Right-click a row or planet for session actions, including rename and review. Renaming a session changes its BuildSpace label and leaves the original shell name intact.

**Needs permission** means you should review a request in the terminal. **Ready for review** means the task has finished. Mark it reviewed to clear the amber indicator.

### Session history

Open **Session history** in the sidebar to search by name, project, workspace, status or session ID. Filter by project or tool. Current sessions include reviewed and stopped sessions hidden from the graph. **Details** opens the session panel. If the terminal is already open, you can go straight to its tab.

BuildSpace keeps the latest 250 session records it has seen per project on this computer. Records include the session ID, provider, provider title or short ID, project, working copy name and activity time. The history table omits prompts, replies and terminal output. A provider title may itself contain task text. Removing a project clears its history records. Provider files and your existing BuildSpace renames and review preferences stay intact.

Older entries appear as **History** and do not generate alerts. Opening history also checks the headers of up to 250 recently modified Codex session files outside the eight-hour monitoring window. **Resume session** rechecks the local file and project before opening Codex. If a provider no longer offers a connection, **Open project** takes you back to the project without starting a CLI.

### Continuing work

- **Hide** leaves tabs running while BuildSpace is open. **Hide instead** is also available when closing the active terminal. Closing a plain terminal ends the programs it hosts. A resumed Codex session may continue through its own background service. BuildSpace asks before closing these tabs or quitting with them open.
- **Reopen session** reconnects an ended view when the session is still listed and supports reconnecting. BuildSpace reuses an existing tab when possible. Plain and resumed terminals are protected from automatic eviction.
- **Copy & open terminal** puts a one-line draft on your clipboard for interactive Claude Code and Codex sessions. Check the prompt before pasting and submitting. Drafts are in memory until you quit. A managed Claude background session can instead offer **Send**. Permission requests must be handled in the terminal.
- **Stop in terminal** takes you to the CLI to interrupt the work yourself. For a managed Claude background agent, **Stop** asks for confirmation and then stops the agent. **Keep running after I close** transfers an eligible Claude session to the background after confirmation.

## Optional: Codex session tracking

Run `codex` in a project terminal to see its star, current activity, latest reply and completion alerts. BuildSpace reads local session files. Clicking a session whose tab was closed opens `codex resume <id>` in a visible terminal. BuildSpace never reads your login file. BuildSpace cannot send messages directly to Codex or stop it. Use a [BuildSpace workspace](#working-in-isolation) to review and merge changes from either tool.

### Optional Codex hooks (experimental)

For permission alerts and helper indicators, run `node scripts/codex-hook.mjs --config` from this checkout to **print** a [Codex hook configuration](https://learn.chatgpt.com/docs/hooks). Review the commands and merge the entries into your own Codex home `hooks.json` if you want them. Preserve existing hooks. Review trust in Codex before using them. The commands reference this checkout and Node by absolute path, so regenerate them if either moves.

The hook writes event names and hashed helper IDs in `buildspace-events` under Codex home, one file per turn with hashed session and turn IDs. It applies to all sessions using that configuration. Files remain until removed. It sends no approval decision. Keep answering requests in the terminal. Remove the added entries to disable the integration. Without hooks, the activity timeline still works where the session format is recognized.

Hook delivery and question detection depend on the Codex version. Live approval, interruption and helper sequences still need verification. After ten minutes without activity, a running Codex process alone cannot establish which turn is active, so a quiet turn can show **Status unknown**.

## Troubleshooting

- **The setup card stays after you fixed something**: click **Check again**. If it still stays, close BuildSpace completely and open it again.
- **Windows blocks the app (Smart App Control)**: the installer copies Electron's own program unchanged and only renames it, because Windows trusts that widely used file but blocks repackaged copies of it. If it's blocked anyway, please open an issue with what Windows said. Don't turn Smart App Control off to get around it: Windows can only turn it back on by resetting the PC.
- **"Claude Code: switch to its native version"** (Claude Code users only): BuildSpace can't start the npm version of Claude Code (`npm install -g …`). Run `claude install` once to switch to the native version, or hide the note if you don't use it with BuildSpace.
- **A Claude Code agent never shows up**: BuildSpace only lists sessions inside projects you've added (the project folder, or its `.claude\worktrees\` copies).

## For developers

- `npm test` runs the tests (Node's built-in test runner).
- Plain JavaScript (ES modules) and Electron. The main process does all process, file and git work; the page is UI only and talks to it over a small fixed bridge.
- `CLAUDE.md` holds the project's rules (AI coding tools that read that file will follow them too), and `SPIKE.md` records the Claude Code behaviour the tracking relies on.
- Set `BUDDY_DATA_DIR` to a scratch folder when testing, so you don't touch your real projects list.

## License

[MIT](LICENSE)

## Working with a team of AI agents

Optional. Projects start in **Manual**, where nothing below applies. Claude Code, Codex and Antigravity are equals here: any of them can be the orchestrator, an agent or a subagent, in any mix.

1. Open a project and choose **Approval-based** or **Autonomous** in the header. Manual projects continue to work without a provider.
2. Open **Team**, choose **Add orchestrator** and select an installed, signed-in Claude Code, Codex or Antigravity CLI. Existing terminal sessions stay independent.
3. Choose **New objective** on the orchestrator and say what you want built, fixed or reviewed. Under **Files**, choose whether agents may edit or only read. Save your test commands here too, one per line, including any install step. To run a script from the project folder on Windows, write `.\test.bat`. Optionally enter project-relative paths such as README.md, AGENTS.md and src/cache.js on separate lines. Only select material you are comfortable sharing with all participating providers. Each selected file contributes up to 3,500 characters. No repository changes are needed.
4. Choose the AIs the orchestrator can use. There is no budget to set: BuildSpace pauses a team after 100 turns or two hours of work and asks before going on. The orchestrator receives your objective, selected excerpts, current eligible team and up to three recent project outcomes. Managed prompts consume provider usage. The CLI checks included usage before sending. Plans and responses are stored locally and can quote shared context. Keep secrets out.
5. In **Tasks**, review the proposed agents and dependencies. Approval-based creates the team on approval and waits for each handoff. In Autonomous, you can explicitly authorize automatic creation and scheduling for this objective or review the plan first. Switching to Autonomous alone never creates agents.
6. Approving a plan lets each editing agent change files freely in its own copy of the project. Anything else it wants waits under **Requests** until you allow or deny it, or is refused by the AI's own limits. The orchestrator can advise, but only you decide.
7. After each task BuildSpace saves the work, runs your test commands and shows the changed files. In Approval-based you accept each task. In Autonomous, work that passes the tests and the orchestrator's review moves on, and you get an alert. Work that changes how tests run, what gets installed or what AI tools are told always waits for you.
8. Accepted work is combined in a separate workspace. Clashes and failed tests go back to the agent that wrote the code. Choose **Review and merge** to see one combined diff with its test result. Your own branch changes only when you merge.
9. Inspect agents, take control or pause at any time. Finish the run yourself when you're happy. Closing BuildSpace ends managed conversations. On restart, inspect saved results before starting further work.

The role templates live under src/main/orchestration/instructions. BuildSpace assembles them locally and sends them on orchestration turns.

**Good to know**

- Test commands run code the agents wrote, with your account's access. BuildSpace removes API keys and sets a time limit, but this isn't a sandbox. Use a team on projects where you'd run that code yourself.
- Your repository's Git hooks don't run for agent work.
- Files your `.gitignore` matches are never saved as agent work. BuildSpace points them out.
- Agents start with network access off and have to ask you for anything more. This relies on each AI's own limits, which on Windows aren't airtight. An AI that can't confirm its limits isn't allowed to edit.
- Continuous improvement isn't built yet. Team features are untested on a Mac.
