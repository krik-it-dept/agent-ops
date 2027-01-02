# Changelog

Each release section becomes the GitHub release notes and the in-app update notes.
The release workflow takes the section whose heading starts with the pushed tag.

## Unreleased - Commands without the browser part, and fixes

- **Commands start without the browser part.** `agent-ops.exe` is now a small
  start file beside the program, `agent-ops-app.exe`. It runs `--report`,
  `--mistake`, `--hook` and the other commands as plain Node, so they need no
  temporary profile folder and answer as soon as they are done, and a link may
  stand anywhere among the options. Everything that calls `agent-ops.exe` keeps
  working. The program file itself still runs commands with the reused profile
  folders of v1.4.1. Folders that earlier versions left in Temp are removed.
- **One secret check.** The mistake and proof logs refuse exactly what the
  backup would skip, name the refused field and say how to reword it. File
  names, web addresses and long folder paths are no longer taken for keys.
- **Logs.** Damaged lines are reported instead of dropped. Two different
  mistakes of one bot and cause are no longer merged, and a mistake can be
  withdrawn only from the bot's own folder. `--mistake --show` prints the newest
  30 and says how many are left out (`--limit`).
- **Scorecard and Orca.** A week is not frozen while a log or journal that
  counts for it could not be read. Closed items that drop out of Orca's full
  100-item list are kept for 35 days.
- **MCP servers.** Secrets in `--flag=value`, `-e NAME=value` and header
  arguments are found, and `.mcp.json` on a network share is never opened.
- **Today and the window.** Today says "May be incomplete" when a source could
  not be read. The search box keeps every typed letter with many plans.
- **Orca plugin.** Keeps the last data while Orca does not answer, goes on past
  a bot it cannot read, shows old open items and finds the installed app.

## Unreleased - Backup branch, and bots that cannot be read

- **The backup has its own branch.** Backups go to `agent-ops-backup` (or the
  branch set in **Settings > Backup**), which holds only backup commits. Your
  own unpushed commits no longer block it and are never pushed by it. It never
  changes your branch, staged files or working files, and never force pushes.
  A branch that holds anything else is refused, and so is a repository that was
  renamed or moved. Bot memory copies are no longer written into
  `agent-skills/bots`.
- **It asks before it removes.** A run stops and lists the files when it would
  take logs, scorecards, rules or drafts, lines of a log, more than 10 other
  files, or anything another PC saved, bot memory included, off the newest
  backup. Moved files with the same content do not count. **Remove from the
  backup** confirms exactly that list, for a log the exact lines shown. A
  backup branch that was deleted on GitHub is started again only after
  **Start a new backup branch**.
- **Links and bytes.** Files behind a folder link or junction are skipped, and
  every file is saved byte for byte whatever the git attributes say.
- **Commit agent-skills.** Settings > Backup shows the commands to commit what
  waits in agent-skills. They name only safe files and list the ones left out,
  such as a possible secret, with the reason. Today reminds you after 7 days.
  The app never commits them.
- **No backup repository, no backup.** The backup no longer falls back to
  `origin`. Until a repository is set, the app says that nothing is backed up.
- **A backup counts only when it reached GitHub.** Otherwise it is tried again
  about every 30 minutes, and every page shows the reason and the time of the
  last good backup.
- **One bot cannot stop the refresh.** A bot Orca cannot read keeps its last
  data and is marked "Out of date" in Bots and Scorecard. A bot on another
  Orca server is marked "On another server" and left out of the counts.

## Unreleased - Skill suggestions

- **Suggestions tab.** Work that came up 3 or more times in the last 30 days
  with no skill for it yet: "Make a skill for: weekly sales report (seen 4
  times: #101, #108, #115, #120)". Done items from all bots are grouped by
  similar titles (the same words, Vietnamese accents folded, shared word
  pairs), and plans by similar steps. A skill in Rules & skills with matching
  words hides the suggestion. Matching is rough; dismiss the poor ones.
- **Variants.** One routine written with different endings ("Send weekly sales
  report north", "... south") is one suggestion with its variants listed
  under it, not a suggestion per ending. Dismissing it hides the variants too.
- **Make a skill.** Writes a skill draft to
  `<data folder>/drafts/skills/<name>/SKILL.md` from the items' titles,
  done-means and proofs, then offers **Copy message for bot**. Agent Ops never
  sends it; a bot finishes the draft and commits it to agent-skills. The name
  is checked (a-z, 0-9 and dashes), links are refused, nothing is written
  outside the data folder and an existing draft is never replaced.
- **Dismiss.** Hides a topic for 90 days; **Show again** brings it back.
- **For the Monday review.** `agent-ops.exe --suggestions [--format text|json]`
  lists the same suggestions without opening a window and writes nothing.

## Unreleased - Daily backup

- **Settings > Backup.** Shows the last run: files copied, files skipped and
  why, the commit and whether the push worked. **Back up now** starts a run;
  the installed app also runs one once a day while it is open.
- **What a run does.** Saves the Agent data folder and each bot's `SOUL.md`,
  `MEMORY.md` and `memory/**` Markdown (as `bots/<bot>/memory-copy/`), and
  pushes only when GitHub says the repository is private. A run with nothing
  new makes no commit.
- **Never copied or committed.** `.env` files, key files, files named
  credentials, secrets or tokens, any `settings.json`, `.claude.json`,
  `auth.json`, `.mcp.json`, `.npmrc`, webhook calls, Lark inbox, tools and
  transcripts. In bot memory, any name with credential, secret, token,
  password or keys in it is also skipped; skills and rules about those topics
  are still backed up. Every file is checked with the backup's secret
  pattern (including `mật khẩu:` and `mk:`) and the
  mistake log's check; matches are skipped and listed. Links are never
  followed.
- **Safe git.** Fixed git calls with the catalog's safe settings and no shell.
  The repository's own hooks do not run. Nothing is backed up during a rebase,
  merge, cherry-pick, revert or bisect. A commit or push is never killed
  halfway when the app closes or installs an update.

## Unreleased - Weekly scorecard, readiness and approve a fix

- **Scorecard tab.** One row per bot, this week next to last week (calendar
  weeks from Monday, local time): tasks done, canceled and opened, median cycle
  time, times it needed you and hours waiting on you, worker failures, right
  first time, closed with proof and redone. "Mistakes logged" sits next to
  every rate, so missing logs show. Pick any of the last 12 weeks or a frozen
  one.
- **Top 3 causes with examples** per bot, from the mistake log; environment
  mistakes are not blamed.
- **Readiness badge.** "Ready for more" when, over the last 2 finished weeks,
  a bot closed at least 5 tasks each week, 80% right first time, 90% with proof
  and no high-severity mistake; otherwise "Stabilize first" with the reason.
  Change the thresholds in **Settings > General > Scorecard readiness**.
- **Approve a fix.** Writes a draft rule to `drafts\` in the Agent data folder
  and a `fix-approved` record in the mistake log, and nothing else. **Copy
  message for bot** puts the hand-over on the clipboard; Agent Ops never sends
  it. The fix shows as applied once the rule or skill appears in Rules & skills
  with a change after the approval.
- **Frozen weekly snapshots** in `logs\scorecards\YYYY-Www.json`. A finished
  week stays live and "not final" for 7 days, so late mistakes and proofs
  count; then it is frozen once Orca's item history is read in full, written
  atomically and never rewritten. A week is flagged when a bot hit Orca's
  100-item list limit.
- **`agent-ops.exe --scorecard [--week last|2026-W50] [--bot X] [--format
text|json]`** for the Monday review automation. The app schedules nothing.

## Unreleased - Rules & skills catalog

- **Rules & skills tab.** One table of every rule and skill agents can load:
  name, kind, source, version, last change, who can use it and flags. Each one
  opens read-only with **Open folder**.
- **Counted once.** Orca profiles link to `~/.claude`, so files are matched by
  real path and profile links are not duplicates.
- **Flags.** Duplicate (same or differs), outdated (for example task-plan v5
  while the app ships v6), changed outside git, not in the agent-skills repo,
  and in the repo but not linked. The last change and its reason come from git
  log and the agent-skills CHANGELOG.
- **Read-only and allowlisted.** Only `SKILL.md` and rule Markdown files are
  opened; a file that is itself a link, or whose real path leaves the known
  rule and skill folders, is never read. Git runs with fixed read commands and
  settings, and only for the agent-skills repository.
- **Reason column and file cap.** The table shows the reason of the last
  change. At most 2000 files are read, agent-skills first, with a warning when
  some are left out.

## v1.6.0 - Today overview (unreleased)

- **Today is the first and default tab.** It answers three questions:
  - **Needs you today:** every open needs-you item with its question, plans
    waiting for you, AI sessions waiting for you and new high-severity mistakes
    (last 7 days, not yet triaged).
  - **Stuck:** items in progress with no event for over 24 hours, items waiting
    for over 3 days, workers that failed, stopped or went missing, and plans
    that are Blocked or stale.
  - **Current work:** per bot, the items in progress, the workers still
    running and workers in any other state (queued, pending, unknown), shown
    with their state name.
- Done and canceled items never show on Today.
- **Summary is one click away** in the next tab (`/summary`); Ctrl+1 still
  opens it. Old `/overview` links open Summary.
- No new IPC: Today combines the plans, bots, sessions and mistakes the app
  already reads.

## v1.5.0 - Bots view, mistake log and proof log (unreleased)

- **MCP servers in Rules & skills.** Every MCP server set up in
  `~/.claude.json`, Orca profiles, project `.mcp.json` files, Claude Code
  plugins and Codex, read straight from the config files: where it is set, its
  transport, the command name or URL host, who can use it, and flags for not
  approved, missing (only for bots the approved list names), needs sign-in and
  a token written into a file inside a git repo. Opening the section starts no
  server. **Check with Orca** asks Orca to start one bot's servers (about 40 s)
  and runs only when you press it. Env values, headers, arguments and URL
  credentials are dropped while reading and never shown, logged or cached.
- **Bots tab.** One card per live Orca bot: its agent, whether it is paused,
  open items by status, live sessions and the newest journal line. Bot folders
  Orca no longer lists are kept apart under a collapsed **Not in Orca** group.
- **Bot page.** Role, Memory, Journal, Skills and Items for each bot. Each open
  item shows its status, done-means, question or what it waits on and since
  when, and its workers.
- **Works while Orca is closed.** The last Orca answers are cached, and a
  "Showing data from ..." banner replaces the error.
- **Read-only and allowlisted.** Agent Ops calls Orca only with fixed read
  commands and opens only bot.json, SOUL.md, MEMORY.md, memory notes and bot
  skills; .env files, credentials, webhook calls, inboxes, tools and prompts are
  never opened.
- **Mistakes tab.** Mistakes agents logged, grouped by cause with this week,
  last week and 30-day counts. Recurring mistakes get a badge: the same cause 3
  times in 30 days, the same bot and cause twice in 14 days, or a rule that
  already exists and did not prevent it. You can log a mistake by hand, triage
  it (change its cause or severity, add a note) or withdraw it.
- **Mistake log command.** Agents run `agent-ops.exe --mistake` with a severity,
  one of 11 fixed causes, what went wrong, why and the rule that would have
  prevented it. `--show`, `--causes` and `--withdraw` read and correct the log.
  Run inside a bot folder, the bot comes from its bot.json.
- **Proof log.** `agent-ops.exe --proof --item <n> --kind <kind> --ref <path or
  URL>` records what stands behind "done"; only the path or URL is kept. Proofs
  show on the Mistakes tab.
- **Append-only and guarded.** Logs are monthly JSON Lines files in the new
  **Agent data folder** setting (`logs\mistakes`, `logs\proofs`), or in the data
  folder when it is not set. Corrections are new records, never edits. Text
  that looks like a password, key or token is refused, every field is capped,
  and the same bot, item and cause within 10 minutes is logged once.

## v1.4.1 - Hook calls leave no temporary folders

- **No more temporary folders from hook calls.** Every `--hook`, `--report` and
  `--handoff` call used to leave an `agent-ops-report-*` folder in the Windows
  temporary folder (about 10,000 a day, tens of GB). Calls now reuse a small set
  of folders, one per call running at the same moment, so nothing new is left
  behind and calls are faster. Output and exit codes are unchanged. Folders left
  by earlier versions are not removed by this update.
- **Behind the scenes.** Secret scanning in the project's checks now reads only
  changed commits with a pinned, checksum-verified Gitleaks.

## v1.4.0 - Sessions, handoffs and agent workload table

- **Hand off before a clear.** Agents write a short handoff note with
  `--handoff`; after `/clear` or a compaction, the next Claude Code session in
  the same folder starts with that note and the workspace's open plans.
  Clearing without a note saves one from the todo list and latest requests.
- **Sessions view.** See each AI session by workspace: working, waiting for
  you, idle or ended, with its todo list and handoff notes.
- **Agent workload as a table.** Summary lists every agent in one table with
  workload, plans, tasks, coordinating, active and completion, plus totals,
  without scrolling.
- **Claude Code hooks kept in place.** The installed app adds its hooks to
  Claude Code settings (yours and each Orca profile's) with a backup first,
  leaves other hooks unchanged, and removes them when Settings > Sessions is
  turned off.

## v1.3.1 - Quieter installer updates

- **Quieter installer updates.** Running the setup `.exe` while Agent Ops is
  open stops the main process before its helper processes, avoiding a false
  "recovered from an internal error" notice on the next start and transient
  process-stop races.

## v1.3.0 - Task progress, plan-state picker and workspace arrangement

- **Task progress at a glance.** Plan pages, List, Board cards and Summary show
  a compact segmented bar with done and doing tasks counted toward the total,
  hover counts by status, `[waiting]` checklist steps, and one-click task
  status filters inside a plan.
- **Change a plan's state anywhere.** Pick a state from the status icon on a
  plan page, List row or Board card, or drag a card between Board columns to
  update only the plan's top `Status:` line, with the same backup and 2-minute
  Undo as Mark as Done.
- **Keep your workspace arranged.** Resize the sidebar, drag plan cards to
  reorder them within a workspace (or press `Alt+Up` / `Alt+Down` in All and
  Starred), reorder and pin open plan tabs at the top, and pin important cards
  on the Board without changing plan files.
- **Compact Summary and plan entry.** Summary pairs Task progress with Agent
  workload above bounded Current work and Recent activity panels. Opening a
  plan shows only Goal and Next above Milestones; waiting/blocked notes and
  open questions live in the Questions tab with an attention dot when needed.

## v1.2.2 - Plan pages focus on goals and milestones

- **Agents beside the task.** On a plan page each task shows its agents and
  "Working now" on the task's own line, wrapping below it in a narrow window.
  The latest result, when there is one, is on the line under the task. This
  replaces the single agent line under each step from v1.2.1.
- **Quieter plan header.** Open plan folder, Copy link, the source file and
  when it was last updated are in the plan's `⋯` menu.
- **Blank instead of "Not reported".** Where no agent, result or report time
  was recorded, the space is left empty.

## v1.2.1 - Update all Skills and zoom with Ctrl

- **Update all.** When newer Skills are available, Settings → Skills shows
  "Update all" with the number of Skills to update, and updates them in one
  step. Skills you changed yourself are left alone, as before; review them
  one by one.
- **Zoom with Ctrl.** Ctrl + mouse wheel, Ctrl + `=` and Ctrl + `-` make the
  whole interface larger or smaller, and Ctrl + `0` goes back to the default.
  The size is the Text size setting, so it is kept the next time you open the
  app.
- **One line less on plan pages.** The workspace name above the plan title is
  gone; it is in the sidebar and in the title's tooltip.
- **Agents on one line.** Under each step, the agent, "Working now" and the
  latest result share one line, and a step nothing was reported for shows no
  extra line. The coordinator and executors at the top are one row.

## v1.2.0 - Mark a plan Done from the Board

- **Mark a plan Done from the Board.** Drag a card into the Done column and
  Agent Ops writes `Status: Done` into the plan file. Only the Status line
  changes; the rest of the file stays byte for byte. A toast offers Undo for
  2 minutes. The card menu (`⋯`) and the plan page also have Mark as Done,
  for the keyboard and screen readers. If the plan changed since you looked at
  it, or it has no Status line, nothing is written and the reason is shown.
  A copy of the original is kept in `backups\plan-edits` in the data folder
  (the newest 50), and the change shows in the plan's activity as "Marked Done
  in Agent Ops". This is the only plan content the app changes.
- **One-colour window top.** On Windows the app bar is now the title bar: the
  white strip is gone, the minimise, maximise and close buttons sit in the app
  bar in the app's light or dark colours, and the bar moves the window.
- **Showing the window keeps your page.** Clicking the tray icon or starting
  Agent Ops again only brings the window forward; it no longer jumps back to
  Summary. Links to a plan still open that plan.
- **Skill v5.** The task-plan skill notes that the owner may mark a plan Done
  from Agent Ops, which only changes its Status line.

## v1.1.1 - Smaller fixes

Fixes for Start with Windows and the work views, and Settings and Help move to
the sidebar.

- **Start with Windows shows as on.** Turning it on in Settings now keeps the
  switch on. Before, the app saved the setting but then read it back under the
  wrong name and showed it as off.
- **Settings and Help in the sidebar.** The Settings gear and the `?` shortcut
  help are now small buttons at the bottom left of the sidebar, next to
  Archive, instead of the top right of the window. The shortcut help is also in
  the Ctrl+K search for when the sidebar is hidden.
- **More keyboard shortcuts.** Ctrl+3 opens Board and Ctrl+4 opens Timeline,
  after Ctrl+1 for Summary and Ctrl+2 for List. Shortcuts and the Ctrl+K search
  keep your current search and agent filter, as the tabs do.
- **Clearer agent names.** A plan the coordinator carries out alone shows one
  agent instead of a chain. Several executors are separated with commas, and
  more than two show as "Multi" with the full list on hover and for screen
  readers. The chain no longer wraps after the arrow in Timeline.
- **Agent workload.** Rows read "1 plan · 3 tasks", show a bar for the share of
  plans, mark the agent you are filtering by, and are disabled when an agent
  has no plans.
- **Board and chart columns.** A plan with a stage the app does not recognise
  but with blocked steps now appears under Waiting instead of To do.
- **Smoother large lists.** The List and Timeline no longer redraw every row
  each time a report arrives.
- **Safer reading of reports.** Agent names, reports and executors that are
  missing or malformed no longer break a plan; unusable report entries are
  skipped.

## v1.1.0 - Work views and agent tracking

The card-style work views from the beta are back, and every AI tool can report
the work it does on a plan.

- **Summary, List, Board and Timeline.** Summary opens with four tiles (active,
  done, updated in the last 7 days, needs attention), cards for current work
  with the agent chain and progress, a status chart, step progress, agent
  workload and recent activity. List shows each step with its plan, agent,
  status, latest result and update time, grouped by plan. Board sorts plans into
  To do, In progress, Review & test, Waiting and Done; Timeline shows plans by
  day. An agent filter in the top bar works across the views, and the plan page
  shows the coordinator, the executing agents and each step's latest result.
- **Agents report their work.** Agents record their own runs with the app's
  report command (`agent-ops.exe --report --agent <name> --plan-file <plan.md>
  --event start|progress|done|blocked|stopped`, with a step line, run ID and
  result). It works while the app runs, prints the run ID or `ok`, and never
  changes the plan. The app reads the reports with the plans: each plan lists
  its latest 50 runs, a run counts as working now for 12 hours after its last
  start or progress, and a report shows up within seconds. Finished runs older
  than 90 days are removed at start.
- **Agent fields in plans.** The `Agent:` line names the coordinating agent and
  a step's `<!-- Executors: A, B -->` comment the agents that worked on it;
  known names are spelled one way (Claude, Codex, Gemini, Antigravity, Cursor,
  Copilot) and the comment is hidden from the step text.
- **Activity** shows "Agent started", "Agent finished" and "Agent blocked", and
  a blocked report is notified.
- **The installed app** keeps `AGENT_OPS_REPORT` and `report-command.txt`
  pointing at its executable; uninstalling removes the variable.
- **Skills version 4** explains the new fields and execution reporting;
  installed Skills show an update.

## v1.0.1 - Easier plan pages and Tasks folder

Fixes from the first installs of v1.0.0.

- **Plan pages put milestones first.** The plan name, status and actions sit in
  the top bar beside search, and the Milestones / Decisions / Questions /
  Activity tabs stay in view while you scroll. Goal and Next sit side by side
  and take at most a third of the window; "Show full summary" opens the rest.
- **Settings.** On/off settings are switches, "Saved" disappears after a moment,
  and a new Text size setting makes the whole interface smaller or larger.
- **No extra "Tasks" level.** The sidebar and Overview list plans by workspace
  directly; labels show just the workspace name.
- **Clearer Tasks folder choice.** A folder that holds one of your workspaces is
  refused with a ready alternative, a new `Tasks` folder inside it, one click
  away. Results of an earlier move no longer stay on screen after you pick a
  new folder.
- **The MIT License** is now included.

## v1.0.0 - First public release

Agent Ops is a Windows desktop ledger for the Markdown plans your AI tools keep.
It reads plan files and shows their goals, next steps, milestones and progress;
it edits no plan content, records no runs and calls no AI model.

- **Setup in four steps.** Welcome, Workspace, Skills and Tasks. Skills are
  optional and installed only for the AI tools you tick.
- **A live ledger.** Overview, List, Needs attention and Archive, plan pages
  with stages, questions, decisions and recent changes. Saving a plan file
  updates the window within seconds; F5 rereads everything.
- **Two plan actions only.** Archive/Unarchive changes the app's list; Delete
  asks first and moves the file to the Windows Recycle Bin.
- **Skills kept safe.** Install, update, replace and remove the shared
  `task-plan` skill with backups; locally changed files are never overwritten
  without an explicit Replace.
- **One Tasks folder.** Plans live in `<Tasks folder>/<workspace>/<plan>.md`.
  Changing the folder can move existing plans, with backups, no overwrites and
  a report for every file.
- **Per-user install, in-app updates.** The installer needs no administrator
  rights. Later releases download, verify and install from inside the app.
- **Replaces the Go beta.** Run this installer once over a beta (v0.2.x to
  v0.4.0): settings and data in `%LOCALAPPDATA%\AgentOps` are kept and the beta
  is kept as a recoverable backup.

Known limitations:

- The installer and app are not code-signed. Windows SmartScreen may show
  **Windows protected your PC**; choose **More info > Run anyway**. Updates are
  trusted through HTTPS and this GitHub repository.
- Windows x64 only.
- Pull request links (`#123` in a plan) need Git on the PATH to find the
  repository; without Git everything else works.
- Delete rechecks the file just before moving it, but a change made in the
  last milliseconds may still be recycled; it stays recoverable from the
  Recycle Bin.
- Folders on network shares or removable drives can be read but their plans
  cannot be deleted from the app.

Earlier sections describe the retired Go beta.

## v0.4.0 - One file to install, no Node.js, a ledger by milestone

v0.3.0 updates to this release in the app. The update removes the Node
collector files; Node.js is no longer needed to run Agent Ops.

- **Install by opening one file.** Releases also publish `agent-ops.exe` with
  its checksum. Opening it offers **Install Agent Ops?** (or run
  `agent-ops.exe --install`): it installs for the current user into
  `%LOCALAPPDATA%\Programs\AgentOps` without administrator access, adds an
  **Agent Ops** Start menu shortcut and an Apps & features entry, optionally
  starts with Windows, and keeps your settings and data. A failed install
  restores the previous files, shortcut and registry values. The download is
  unsigned: SmartScreen may need **More info > Run anyway**.
- **Uninstall** from Apps & features or `agent-ops.exe --uninstall`: removes
  the app, shortcut, startup entry, protocol and uninstall entry, keeps the
  data folder unless you untick it, and removes AI client skills only when you
  tick that box (through the same guarded removal as Settings > Integrations).
- **The earlier install moves once.** The first plain start (sign-in or the
  shortcut) of this release from `%USERPROFILE%\.claude\tools\workboard`
  moves it to the new folder after the new copy is running and healthy. The old
  folder is kept beside it with a `.backup-<time>` suffix, and `task-sync.mjs` and
  `task-report.mjs` stay at the old path for older sessions that still call
  them there.
- **No Node.js.** The plan collector is built into the app. The update removes
  `tasks-overview.mjs`, `plan-reader.mjs` and the Node migration shim;
  `task-sync.mjs` and `task-report.mjs` stay as stubs for older sessions that
  still run them with Node. Nothing is written into your repositories any more
  (no `.tasks/tong-hop.md`).
- **One bad plan no longer breaks the board.** A plan that cannot be read or
  parsed shows a small warning on its row and page (left-out plans are listed
  in the warning banner), and every other plan still shows. Header lines and
  steps inside code blocks are ignored.
- **Ledger by milestone.** A plan page shows its goal, status, Next and
  progress, Blocked and Waiting callouts first, then collapsible milestones
  with their summary and done/total. The sidebar and lists group plans by
  project and repository, with each repository's Git worktrees and branches.
  Every view and plan has its own address, so Back, Forward and copied links
  work. A refresh redraws only plans that changed and keeps focus, the search
  caret, scroll position and open sections.
- **Safer files.** State, settings and config files are replaced atomically
  and survive files held by an editor or antivirus; the activity log is kept to
  a bounded size.
- **Private to your Windows account.** Every request needs this session's
  secret, so other Windows users on the same PC cannot read your board. When
  port 7790 is taken by another user or program, Agent Ops uses another port,
  and a second launch or a notification click still opens the running app.
  After this update, close a window that was already open and open Agent Ops
  again from the tray.

## v0.3.0 - A read-only work ledger

Agent Ops now only reads plans. Orchestration (worktrees, workers, hand-offs)
belongs to Orca. The previous release is v0.2.3; v0.2.1 to v0.2.3 update to this
release in the app. An older installation cannot, and is reinstalled once from
the package.

- Keeps the v0.2.2 and v0.2.3 desktop workspace, command search, Geist font
  and the optional Done archive. Archive is a read-only view filter: it never edits or
  moves a plan file.
- Run reporting is retired: no run history, no executor or agent attribution,
  no worktree slots, and no status changes from the app. `task-sync.mjs` and
  `task-report.mjs` stay as stubs that exit 0, so older sessions and hooks keep
  working; `task-report.mjs --run-cli ... -- <CLI> <arguments>` runs the CLI
  unchanged.
- The update migrates once, with backups of every file it changes or deletes:
  it removes the Claude reporting hooks (also from Orca's Claude profiles) and
  the managed reporting instruction blocks, replaces task-plan skills that were
  never edited, keeps edited ones as **Modified locally**, deletes the old run
  history and lists text you wrote that still uses the old name. Text outside
  the managed markers is never edited.
- The task-plan skill is static (plan format and location, Orca mapping) and
  built into the app. **Settings > Integrations** is a list of skills folders
  you choose: add one with the folder picker or a pasted path, or from the
  folders found on this computer (Claude Code, Codex, Antigravity / Gemini and
  Orca profiles are only suggested, never added on their own). Per folder you
  can install or update the skill, view a diff of local changes with **Keep
  mine** and **Replace**, remove the skill, edit the path, turn the folder off
  or take it off the list, and add an optional one-line reminder to its
  instruction file. First-run setup lists the same suggestions, unchecked.
  The migration seeds the list from the skill folders it finds. Updates never
  write AI client files; a newer skill shows as **Update available**.
- Renamed to Agent Ops everywhere: data folder `%LOCALAPPDATA%\AgentOps`
  (settings are copied once from the old folder), the `agent-ops:` protocol,
  the **Agent Ops** startup entry (the old protocol and startup entry are
  removed), `AGENT_OPS_*` variables and the `X-Agent-Ops` request header.
  The app's Edge profile lives in the new data folder, so preferences kept in
  the browser (stars, recent plans, collapsed groups, view settings) start
  fresh once; plans and settings are unaffected.
- The plan list, board, history and summary no longer show agents, executors,
  run evidence or slots.

## v0.2.3 - Sidebar header spacing

- Move the sidebar toggle to the left edge of the header and remove the fixed
  logo/title block that left a 244-pixel gap when the sidebar was hidden.
- Keep the toggle in the same position with the sidebar open or closed, including
  narrow windows. Existing navigation preferences and Ctrl+B remain available.

## v0.2.2 - Desktop workspace and Archive

- Quieter light and dark surfaces, bundled Geist typography and readable task rows.
- A project tree, persistent plan tabs and a resizable details pane keep plans
  beside the workspace on wide windows. Narrow windows use a focused dialog.
- Ctrl+K searches plans and commands, including Vietnamese without accents.
  Shortcut hints expose view switching, sidebar navigation and Settings search.
- Summary puts current work and recorded next actions first, with direct plan
  previews and the existing status and execution evidence.
- Settings > General > Plans adds automatic archiving, off by default. Plans
  explicitly marked Done enter Archive and return when their status is reopened.
  Original files, task markers and execution evidence stay in place.
- Fixed a false error in plan previews caused by reading hidden banner buttons.

## v0.2.1 - Release and update foundation

This is the bridge release: install it before any release that adds, renames or
removes program files. A v0.2.0 installation updates to it in the app as usual.

- Updates no longer need GitHub CLI. The app checks the public release with an
  anonymous GitHub request and downloads over HTTPS. Offline, rate-limited and
  missing-release cases show a specific message.
- Each release publishes a package manifest (files, sizes, SHA-256 digests and files
  to remove). The updater checks the package against it and fixed path rules
  instead of a file list built into each version, so later releases can change the
  file set. Removed files are backed up and restored if the update fails.
- Logs: `<data-dir>\logs\agent-ops.log` (rotated at 1 MB, five files kept) records
  start, plan refresh failures, update steps and errors. The update helper writes
  `update.log`.
- Crash recovery: background work and requests recover from internal errors, log
  them and show a notice with **Open logs**. A crash that ends the app is reported
  on the next start.
- **Settings > About** adds **Open logs folder** and **Copy diagnostics** (versions,
  Windows build, counts, switches and fixed failure categories; never plan
  content, project names or paths). Logs stay local and can contain folder paths.
- Old update staging folders are pruned; the newest three are kept.
- Builds of an untagged commit report `vX.Y.Z-dev.<commit>` and are never offered
  updates. Releases are built by the release workflow from a version tag.

## v0.2.0 - First-run setup and project folders (2026-11-10)

- First-run setup chooses project folders with the native folder picker; no
  hard-coded paths remain. Settings has General, Projects and About.
- Shared `config.json` for the app and the reporting helpers, with a one-time
  migration of the previous fixed folders.
- Orca-style interface: one board grouped by project, repository and plan, system
  font, light and dark app icons, one **Update and restart** button with **Skip this
  version**.
- Windows notifications appear as Agent Ops with its own icon. Fixed a command
  injection path through notification content.
- Updates keep a skill, hook or instruction block that the owner edited, and report
  it as modified locally.

## v0.1.4 (2026-11-10)

- Delegated CLI workers are recorded by the host runner outside the worker sandbox;
  plans without agent metadata no longer break attribution.

## v0.1.3 (2026-11-10)

- A failed update's recovery message stays visible after restart instead of being
  replaced by the next automatic check.

## v0.1.2 (2026-11-10)

- In-app updates: verified download, backup, replacement, health check, rollback
  and automatic reload of the open window.

## v0.1.1 (2026-11-10)

- Plan sections share one alignment; grouped lists keep whole-plan progress.

## v0.1.0 (2026-11-09)

- First release: local dashboard of `.tasks` plans with live refresh, activity,
  notifications, and the shared task-plan reporting workflow for Claude, Codex and
  Gemini clients.
