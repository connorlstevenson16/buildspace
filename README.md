# BuildSpace

A desktop workspace for developers who work from the terminal. Every project gets its own terminals, file browser and editor, and view of what's changed in git, all in one window. Use whatever command-line tools you like: git, npm, test runners, AI coding tools, or plain commands.

Your projects show up as galaxies on one screen, so you can see all of them at a glance and jump between them.

**Windows 11, plus new Mac support that nobody has tried on a real Mac yet.** See [Install](#install).

## What it does

- **All your projects in one window.** Add a folder and it becomes a project with its own terminals and files. `Ctrl+1` to `Ctrl+9` switch between them.
- **Terminals inside the app.** `Ctrl+N` opens a PowerShell in the project folder. Open as many as you need, in tabs, and run anything there.
- **Browse and edit files** (`Ctrl+Shift+E`) in VS Code's editor. Changes save by themselves a second after you stop typing. It's for quick edits: you get syntax colours but no autocomplete or error checking. If something else changes a file while you're editing it, saving waits and you choose which version to keep.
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

## Agents and terminals

| | Where it works | Use it for |
|---|---|---|
| **New agent** | Its own copy of the project, on its own Git branch | Any AI that changes code |
| **New terminal** | The main project folder | Running your app, quick commands |
| **Orchestrator** | The main project folder | Planning, and code when that makes sense |

An agent can't overwrite anyone else's work, because nobody else is in its copy. The copy starts from your last commit, so unsaved changes, installed packages and ignored files like `.env` aren't in it. If you start an AI in an ordinary terminal while another one is working in the main folder, BuildSpace warns you.

Each agent's row shows how many files it changed. **Review** shows the changes and merges them into your branch. If the agent is finished, one click closes its terminal, commits what's left, merges and removes the copy with its branch. Files your `.gitignore` matches aren't merged, and the review lists any that go away with the copy. Keep the main folder committed, or merging waits. Closed agents stay in the list until you merge or discard their copy. Click one to carry on where it left off.

**Discard** asks you to type the name, then deletes the copy with everything in it.

### When two agents change the same lines

Git combines changes to different parts of a file by itself. For the rest:

1. BuildSpace test-merges the copies in the background, including unsaved work, without touching any of them. A clash shows on the agents' rows, and the orchestrator is told.
2. Merge the one you want first.
3. The other agent's row now shows **Solve**. It puts a request in that agent's terminal: bring your branch into its copy, solve the clash there, run the tests. You press Enter to send it.
4. Review it again and merge.

If an agent installs packages in a project that has no `.gitignore` for them, its row says how many files aren't ignored. **Review** then offers to ignore the packages first, so they don't end up in your project.

Changes can fit together line by line and still break each other, such as when one agent renames something another still uses. Watching for that is the orchestrator's job. It can read every agent's changes and suggest an agent to test them together. It can still miss things, so try your project before you ship it.

## Finding a session

Claude Code and Codex sessions show the task name above the provider and status. Select a sidebar row to go to its terminal when available. Select an agent for details. Right-click a row or planet for session actions, including rename and review. Renaming a session changes its BuildSpace label and leaves the original shell name intact.

**Needs permission** means you should review a request in the terminal. **Your turn** means the task has finished. Mark it reviewed to clear the amber indicator.

### Session history

Open **Session history** in the sidebar to search by name, project, workspace, status or session ID. Filter by project or tool. Current sessions include reviewed and stopped sessions hidden from the graph. **Details** opens the session panel. If the terminal is already open, you can go straight to its tab.

BuildSpace keeps the latest 250 session records it has seen per project on this computer. Records include the session ID, provider, provider title or short ID, project, working copy name and activity time. The history table omits prompts, replies and terminal output. A provider title may itself contain task text. Removing a project clears its history records. Provider files and your existing BuildSpace renames and review preferences stay intact.

Older entries appear as **History** and do not generate alerts. Opening history also checks the headers of up to 250 recently modified Codex session files outside the eight-hour monitoring window. **Resume session** rechecks the local file and project before opening Codex. If a provider no longer offers a connection, **Open project** takes you back to the project without starting a CLI.

### Continuing work

- **Hide** leaves tabs running while BuildSpace is open. **Hide instead** is also available when closing the active terminal. Closing a plain terminal ends the programs it hosts. A resumed Codex session may continue through its own background service. BuildSpace asks before closing these tabs or quitting with them open.
- **Reopen session** reconnects an ended view when the session is still listed and supports reconnecting. BuildSpace reuses an existing tab when possible. Plain and resumed terminals are protected from automatic eviction.
- **Copy & open terminal** puts a one-line draft on your clipboard for interactive Claude Code and Codex sessions. Check the prompt before pasting and submitting. Drafts are in memory until you quit. A managed Claude background session can instead offer **Send**. Permission requests must be handled in the terminal.
- **Close chat** (the ✕ on a chat's row, or right-click) ends a background chat and takes it off the list. Nothing is deleted: the conversation stays in **Session history**, where you can open it again, and its files stay where they are. It also works for a chat whose folder no longer exists. If a closed chat starts working again somewhere else, it comes back to the list.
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

Optional. Everything happens in terminals, and Claude Code, Codex and Antigravity are equals: any of them can be the orchestrator, an agent or a subagent.

1. Open a project and choose **Start orchestrator**. Pick an AI. It opens in its own terminal, in your project folder.
2. Talk to it about what you want to build. This is the project's main chat. If it can do the job alone, that's all there is.
3. When splitting the work would help, it makes a plan with agents. How much it may do without asking is up to you, see below. Each agent opens in its own terminal with its own copy of the project, and starts on its task.
4. Click any agent, in the sidebar, the tabs or the galaxy, to watch it. Click the project's name at the top to get back to the galaxy.
5. When an agent reports its work, the orchestrator reads it, asks for changes or accepts it. Tasks that were waiting for it then start.
6. When everything is accepted, the orchestrator tells you what was done and in which order to merge. Tell it to merge, or choose **Review** on a row to see the changes and merge them yourself. Your own branch changes only when you say so.

**Already have a main chat in this project?** Make it the orchestrator. Right-click it and choose **Make orchestrator…**, or choose **Use a chat you already have…** under **Start orchestrator**. BuildSpace closes it where it runs and opens the same conversation again with its new role, so it still knows everything. It must be idle, and a Claude Code chat that is open outside BuildSpace has to be closed there first. If it worked on a branch of its own, you see how many commits aren't in your main branch yet, because new agents start without them.

**You can steer everything from the orchestrator's chat.** "Tell Data to use CSV files" reaches that agent, also when it had finished or you opened it yourself. "Merge Data" merges its work into your branch, or does so as soon as the work is finished and accepted. If it clashes, nothing changes and the agent solves it in its own copy first. After such a merge the copy stays until you remove it with **Review**. Nothing is ever pushed.

**One agent for each part.** When you build further on something, the agent that already knows it goes on in the same terminal, with the latest version of your project. If it's busy, the new task waits its turn. The plan shows for each task who continues and who is new.

**All your AIs get used.** New agents are shared out over the AIs you have installed, whichever one is the orchestrator. Want a certain one? Just say so.

**The right model for each task.** The orchestrator chooses the model for each new agent: a small, fast one like Haiku or GPT Sol for reading a document, a strong one like Opus for large changes, and the very strongest only where it really matters. It judges every task by itself, and when in doubt between two it takes the better one. The plan shows the AI, the model and why before you agree. Want a certain model? Tell the orchestrator.

**You hear about news.** When an agent reports and the orchestrator has looked at it, you get an alert with what it says, or a note at the top of the window if you're in BuildSpace. The orchestrator stays amber until you open it. You also get an alert when an agent asks for permission. If that happens while you're in BuildSpace, the alert comes after you switch to something else, if the question is still open.

The orchestrator sees your other chats in the project, what each said last, and what they finish later. It can't give them work: only you talk to those. For work it should hand out, let it open agents.

You can also open one yourself with **New agent**. It waits for you to say what to do, and the orchestrator hears about its work like any other.

### How much it may do by itself

The small menu next to the project's name:

| | What happens |
|---|---|
| **Manual** | You open agents and hand out work. The orchestrator can only advise. |
| **Approval-based** (the default) | It proposes a plan or an agent. You see it next to its name and say yes or no, once for the whole plan. Nothing opens before that. |
| **Autonomous** | It plans, opens agents, hands out work, checks it and asks for changes without asking you. |

Whatever you choose, nothing is merged unless you say so, and only you can throw work away, answer permission questions or change this menu. The orchestrator can merge only while it answers a message you typed, never because an agent reported something. BuildSpace itself checks this for every request, so an AI can't talk its way around it. You can switch while agents work, and it counts from that moment. Nothing is closed or lost.

The same menu has **Pause the team**, **Stop the team** and **Team settings**: which AIs it may open, the commands that test the work, and an optional limit on how many agents work at once. There's no fixed limit otherwise. When memory, disk space or processor time run short, new agents wait in line.

### Stepping in

- **Watching changes nothing.** Open any agent's terminal and look.
- **Take control** (at the top of an agent's terminal) makes it yours. The orchestrator is told and can't give it work until you choose **Return to orchestrator**. The others go on.
- **Waiting for you** on a row means that agent's AI asks for something only you can allow. Answer in its terminal.
- After BuildSpace restarts, the team is paused. **Resume the team** picks up the same conversations. Finished tasks aren't done again.

### How news travels

- **Claude Code and Codex** hear about news as soon as they're free, without anything being typed into their terminals. While you're typing in one, it isn't disturbed.
- **Antigravity** does the same with a small command it keeps running, shown under its prompt as `buildspace wait`. If that command was stopped, its row says **News is waiting. Send it a message**, and it starts again with your message.
- Agents you opened yourself never wake anyone. Their news is added to your next message.
- If an AI closes or crashes inside its terminal, its row offers **Continue**. If it runs out of quota, the row says so, and the orchestrator can suggest another AI for that task.

### Good to know

- With a task from an approved plan, an agent may edit files in its own copy without asking. Claude Code still asks before it runs most commands, so a Claude agent can stop until you answer. If you pick an answer that turns on Claude's auto mode, that terminal stops asking. **Shift+Tab** in it switches back. Codex runs commands inside its own sandbox and asks for anything outside it. Antigravity asks before most commands too. BuildSpace starts it without its auto mode, which a personal account otherwise has on.
- Claude Code and Antigravity ask once whether you trust a folder. Each agent's copy is a new folder, so its row says **Check its terminal** until you answer.
- Test commands you save run on each finished task, in that agent's copy, with your account's access to the computer. API keys are removed first.
- The first time you use Codex this way, it says **Hooks need review**. Choose **Review hooks**, check that all three commands start with `buildspace hook` and trust them. It asks once, and again if an update changes them.
- One AI reads what another one wrote, so parts of a Codex conversation can reach Claude, for example. Messages are also saved in BuildSpace's data folder. Keep secrets out.
- An agent's own copy keeps work apart. It isn't a security barrier: programs an agent runs have the access its AI's own settings give them.
- Agents start from your last commit. Commit first if they need newer work.
- Using more agents uses more of your subscriptions. BuildSpace never passes API keys to them. If you've turned on paid extra usage with a provider, that provider's own rules decide when it's used.
- Your repository's Git hooks don't run for the copies agents write in.
- Closing BuildSpace ends these terminals. The orchestrator and any agent with a copy stay in the list as **Closed**.
- Untested on a Mac.
