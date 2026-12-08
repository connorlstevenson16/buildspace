# BuildSpace

A desktop workspace for coding from the terminal across all your projects: terminals, files and git changes for each project in one window. Use whatever command-line tool you like (Claude Code, Codex, or just plain commands).

If you use Claude Code, BuildSpace also keeps an eye on its sessions. Each project shows up as a galaxy, and its Claude Code agents are stars coloured by what they're doing. Amber means an agent needs you: it's waiting for an answer, or it finished and you haven't reviewed its work yet.

**Windows only for now** (tested on Windows 11). Mac support is planned.

## What it does

- **Terminals inside the app.** `Ctrl+N` opens a PowerShell in the project folder. Run `claude`, `codex` or anything else there.
- **Browse and edit files** (`Ctrl+Shift+E`) in VS Code's editor, with what's changed marked. `Ctrl+S` saves. It's for quick edits: you get syntax colours but no autocomplete or error checking. If an agent changes a file while you're editing it, you're asked before anything is overwritten.

With Claude Code, you also get:

- **See every session at once.** Working, waiting for you, finished, failed, across every project you add. Click an agent for a plain-English timeline of what it did. Background agents open in tabs too.
- **Keep running after I close.** A `claude` running in one of your terminals normally ends when you close the app. One click turns it into a background agent that keeps going, with the same conversation.
- **Desktop alerts** when an agent starts waiting for you, finishes or fails (by default only when the app isn't in front).
- **Quick reply** to an agent that's waiting, without opening its terminal. Permission prompts are never answered from the app: you always review those in the terminal.
- **Review & merge.** For an agent that worked in its own copy of the project (a git worktree), see what it changed, then merge it into your branch or throw it away. A merge that would clash is cancelled and your branch is left exactly as it was. The file viewer can show each agent's copy too.

## What you need

| | |
|---|---|
| Windows 11 | Tested on standard (x64) PCs. Windows 10 and ARM PCs should work but haven't been tested yet. |
| [Node.js](https://nodejs.org) 22 or newer | Only used to install the app. The LTS version is fine. |
| [Git](https://git-scm.com/download/win) | Projects need to be git repos. The app can set one up for you. |
| Claude Code 2.1.334 or newer (optional) | Only for the Claude Code features above. Everything else works without it. Check with `claude --version`. |

## Install

Paste this one line into PowerShell:

```powershell
irm https://raw.githubusercontent.com/connorlstevenson16/buildspace/main/install.ps1 | iex
```

It checks for Git and Node.js (and offers to install whichever is missing, asking first), downloads BuildSpace to `%LOCALAPPDATA%\BuildSpace-source`, and installs it. You can [read the script](install.ps1) before running it; it's short.

That puts BuildSpace in your Start menu and on your desktop. It installs just for you (no admin rights) into `%LOCALAPPDATA%\Programs\BuildSpace`.

**To update:** close BuildSpace and run the same line again.

**To uninstall:** in PowerShell, `cd "$env:LOCALAPPDATA\BuildSpace-source"` then `npm.cmd run uninstall-app`. Afterwards you can delete that folder. Your projects list and settings stay in `%APPDATA%\BuildSpace`; delete that folder too if you want them gone.

### Or install by hand

```powershell
git clone https://github.com/connorlstevenson16/buildspace.git
cd buildspace
npm install
npm run install-app
```

To update a by-hand install: close BuildSpace, then in the `buildspace` folder run `git pull`, `npm install` and `npm run install-app` again. To uninstall it: `npm run uninstall-app`.

To run it without installing (handy when changing the code): `npm start`.

## Getting started

If Git is missing, BuildSpace shows a setup card with the command that installs it. Once you've run it, the card goes away by itself. (If you have Claude Code but BuildSpace can't use it, you get a note you can hide.)

1. Open BuildSpace and click **Add project**. Pick a project folder.
   - If it isn't a git repo yet, or has no commits, the app offers to set that up. Each step asks first. Files that look like secrets (`.env`, keys…) are kept out of the first commit and listed for you.
2. Press `Ctrl+N` for a terminal in that folder and use whatever tool you like.
3. With Claude Code: a `claude` you run there appears in the app straight away, and background agents you start with `claude --bg` show up too.

## Privacy and safety

- **No network.** BuildSpace makes no internet connections of its own: no accounts, no telemetry, no analytics. Your projects list and settings stay on your PC.
- **Your Claude login, not API billing.** Sessions started from the app never get `ANTHROPIC_API_KEY`, so they use your Claude Code login rather than pay-per-use API credit.
- **Never auto-approves.** The app always uses Claude Code's manual permission mode, and never answers permission prompts for you.
- **Nothing destructive without a click.** Merge, discard, stop and git setup all ask first. Discarding an agent's work asks you to type its name.
- **Only add folders you trust**, as you would when opening them in an editor. Merging and committing run a project's own git hooks, as git always does.

## Troubleshooting

- **The setup card stays after you fixed something**: click **Check again**. If it still stays, close BuildSpace completely and open it again.
- **"Claude Code: switch to its native version"**: BuildSpace can't start the npm version of Claude Code (`npm install -g …`). Run `claude install` once to switch to the native version.
- **An agent never shows up**: BuildSpace only lists sessions inside projects you've added (the project folder, or its `.claude\worktrees\` copies).
- **Windows blocks the app (Smart App Control)**: the installer copies Electron's own program unchanged and only renames it, because Windows trusts that widely used file but blocks repackaged copies of it. If it's blocked anyway, please open an issue with what Windows said. Don't turn Smart App Control off to get around it: Windows can only turn it back on by resetting the PC.

## For developers

- `npm test` runs the tests (Node's built-in test runner).
- Plain JavaScript (ES modules) and Electron. The main process does all process, file and git work; the page is UI only and talks to it over a small fixed bridge.
- `CLAUDE.md` holds the project's rules, and `SPIKE.md` records verified Claude Code behaviour.
- Set `BUDDY_DATA_DIR` to a scratch folder when testing, so you don't touch your real projects list.

## License

[MIT](LICENSE)
