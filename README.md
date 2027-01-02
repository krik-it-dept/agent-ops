# Agent Ops

A Windows desktop ledger for your plans. Agent Ops reads Markdown files and shows their goals,
next steps, milestones and progress. Refresh reads files; it does not call an AI model.

- **Workspace** is where your work lives.
- **Skills** give your AI tools a shared plan format.
- **Tasks** is the folder where those tools keep plans, grouped by workspace.

Use Today, Summary, List, Board, Timeline, and Needs attention to find work.
Switch between Cards and Table in supported views. Each view remembers its layout. Search with Ctrl+K, refresh with
F5 and open Settings with Ctrl+,. Plan pages show recorded stages, questions, decisions and recent
changes. Light/dark appearance, private stars, recent plans and open tabs survive launches.

Agent Ops never assigns work. The only plan content it changes is the top Status value, when you
choose a Plan state through its icon or drag a card between Board columns. Mark as Done remains
available in the card menu (`⋯`) and on the plan page. It keeps a backup, refuses if the file changed
since you looked at it, and offers Undo for 2 minutes. Checklist task statuses stay unchanged.
Pin Board cards without changing state; reorder or pin open Plan tabs from their menu or by dragging.
Drag Plan cards in the sidebar to reorder them within their workspace, and drag the sidebar edge to resize it. Summary puts task links and agent workload first, with bounded Current work and Recent activity panels and Show more controls; Plan pages keep Goal and Next compact at the top while Waiting for owner / Blocked notes and open questions live in Questions.
Delete asks for confirmation and moves the file to the Windows Recycle Bin. Closing the window
hides it in the notification area; choose Quit there to exit.

## Install

Download `agent-ops-setup-<version>.exe` from [Releases](https://github.com/krik-it-dept/agent-ops/releases)
and run it for your Windows account. The installer is unsigned, so Windows may ask for an extra
confirmation. Edge and Node.js are not required to run it. See [INSTALL.md](INSTALL.md).

An existing Go beta needs this installer once. Settings and backups remain in
`%LOCALAPPDATA%/AgentOps`; plan files stay in their chosen folders. Later releases update from
inside the app after you choose Update and restart.

## First run

Setup walks through Welcome, Workspace, Skills and Tasks. Skills are optional and installed only
when chosen. Settings > Tasks can move older workspace plans into the chosen folder, with backups,
no overwrites and a report for every file. The app keeps `AGENT_OPS_TASKS` and `tasks-dir.txt`
current so AI tools find that folder without a fixed path in the skill.

Settings > Tasks also manages read-only repository task lists: a label and the
full path of a repository's `Task list.md`. The list starts empty; add each
repository you want to follow. Each `## ` heading becomes a milestone;
its bullets become steps (✅ done, ⚠️ partly done, ❌ blocked, ⏸️ waiting, an
unmarked top-level bullet not started). The newest section, the first in the
file, sets the list's state, and only its steps appear in List; the plan page
shows the whole file. The files stay in their repositories and are only read
(4 MiB cap, no links on the path); Agent Ops offers no state change, Mark as
Done or Delete for them. Settings names why a list is not shown: Not found,
Too large, a link on the path, or Cannot be read.

## Agents and their work

A plan's `Agent:` line names the agent coordinating it, and a step can end with
`<!-- Executors: Codex -->` to name the agents that worked on it. Agents also report their own runs
with the installed app in command mode, for example
`agent-ops.exe --report --agent Codex --plan-file <plan.md> --step-line 42 --event start`, which
prints a run ID to continue with `--event progress`, `done`, `blocked` or `stopped` and a `--result`.
Reports go to `%LOCALAPPDATA%/AgentOps/runs` while the app runs; the window shows who is working now
and each run's latest result. The app keeps `AGENT_OPS_REPORT` and `report-command.txt` pointing at
the command, and the task-plan skill tells agents how to use it. Reports never change plan files.

## Sessions and handoffs

Before a long session is cleared, the agent writes a handoff note with
`agent-ops.exe --handoff --agent Claude --text "<done, next, decisions>"`; other clients read the newest
note for their folder with `--handoff --show`. The installed app also keeps its hooks in Claude Code
settings (the user's `~/.claude/settings.json` and each Orca profile's), with a backup under
`%LOCALAPPDATA%/AgentOps/backups/claude-settings` before every change. Through
`agent-ops.exe --hook agent-ops-hooks-v1`, sessions record their todos, prompts and waits under
`%LOCALAPPDATA%/AgentOps/sessions`, save a note automatically when cleared or compacted without one, and
get the newest note plus the workspace's open plans when the next session starts. The Sessions view shows
these records; Settings > Sessions turns the hooks off and removes them. Other hooks stay unchanged.

## Bots, mistakes and the weekly review

When Orca is installed, **Bots** shows one card per Orca bot with its open items, live sessions
and newest journal line; Agent Ops calls Orca only with fixed read commands and caches the last
answer so the view works while Orca is closed. **Mistakes** lists the mistakes agents log with
`agent-ops.exe --mistake` (and proofs logged with `--proof`), grouped by cause, with recurring
mistakes flagged. **Scorecard** compares each bot's week with the last one and shows a readiness
badge; **Suggestions** lists repeated work that no skill covers yet. **Rules & skills** is a
read-only catalog of every rule, skill and MCP server agents can load. Settings > Backup can save
that folder and bot memory to a private GitHub repository you choose (see below). The logs live in the Agent data folder set in
Settings > General.

## Backup branch and restore

The installed app backs up once a day to a branch of its own, `agent-ops-backup`, in the private
repository set in **Settings > Backup**. The branch holds only backup commits: the Agent data folder
(`agent-skills/`) as it was on disk, and each bot's memory under
`agent-skills/bots/<bot>/memory-copy/`. It shares no history with your own branches; never merge it
into one and never commit to it. The backup never changes your branch, staged files or working
files, and never force pushes. Secrets, `.env` files, settings and transcripts are left out, and
**Settings > Backup** lists every skipped file with the reason.

A run that would take logs, rules or many files off the newest backup stops and asks first. The usual
cause is a new PC that is not restored yet. To look at a backup or restore from it, get the branch
into a new folder, which changes nothing in your own checkout:

```powershell
git clone -c core.autocrlf=false --single-branch --branch agent-ops-backup https://github.com/<owner>/<name>.git C:\backup-restore
robocopy C:\backup-restore\agent-skills <your agent-skills folder> /S /XD memory-copy
Copy-Item "C:\backup-restore\agent-skills\bots\<bot>\memory-copy\*" "$env:USERPROFILE\.orca\bots\<bot>\" -Recurse -Force
```

The second and third commands overwrite files with the same name, so look first whether yours are
newer. robocopy's exit codes below 8 mean success. Delete the folder afterwards: it holds bot memory.

**The backup branch is gone.** If someone deleted it on GitHub, the backup stops and says so. This PC
still has its history: find the commit under `refs/agent-ops/backup-pushed` and push it back.

```powershell
git -C <your repository> for-each-ref refs/agent-ops
git -C <your repository> push https://github.com/<owner>/<name>.git <commit>:refs/heads/agent-ops-backup
```

To begin again instead, click **Start a new backup branch** in **Settings > Backup**.

## Orca plugin

[`orca-plugin/`](orca-plugin/README.md) is an optional, read-only Agent Ops panel for Orca: bots
that need you or are stuck, recent mistakes and items closed without proof, the newest plans and repository task lists, and
which tools agents use. It reads the same `config.json` and logs as the app and changes nothing
outside its own plugin storage. See its README to develop or load it.

## Development

Use Windows x64 and Node.js 24 (see `.nvmrc`). Go is not needed.

```powershell
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run smoke
npm run package
npm run smoke:packaged
```

`npm run dev` opens the app with `.dev-data`. Tests use temporary data and AI profiles.
Never point development at installed data. `AGENT_OPS_DATA_DIR` selects an explicit local folder.

Packaging writes an unsigned per-user NSIS installer, block map and update metadata under
`dist/electron`; it installs and publishes nothing. Untagged packages are development versions
and do not check for updates. The release workflow creates a draft for review.

The app uses Electron main/preload/renderer processes, React, TypeScript and Vite. Files and
native actions stay in main; the sandboxed interface uses typed IPC. No local HTTP server runs.
See [development](docs/development-electron.md), [architecture](docs/electron/architecture.md),
[IPC](docs/electron/ipc-contract.md), [integration](docs/electron/integration.md) and
[install/update](docs/install-and-update.md).

CI runs the `secret-scan` check on pull requests and pushes to `main`, using the checksum-verified
Gitleaks 8.30.1 binary. It checks every commit in the event range, even when a later commit removes
the secret. A merge finding counts when Gitleaks reports it for the same file, rule and line range
in the diff against every parent. This filters findings inherited from a parent, including `main`
when you merge it into a pull request. Findings in CI logs show only the commit, file, starting line
and rule. CI never scans the full history.

`.gitleaks.toml` extends the default rules, and `.gitleaksignore` records only exact known
fingerprints with rotation tracking. Never allowlist a whole file or path. Both files are loaded
from the PR base or push's previous commit, so a change cannot exempt its own secrets. A missing
policy uses default rules and no ignores. Inline `gitleaks:allow` comments and Git attributes do not
bypass the check. Retargeting a PR triggers another scan. A force-push whose previous commit is
unavailable fails closed. Restore that commit's availability before rerunning. A newly created
branch (zero previous SHA) scans only its tip, with default rules and no ignores.
To roll back this gate, remove the required check first (if one was set), then revert the PR.

## License

Agent Ops is released under the [MIT License](LICENSE).
