# Agent Ops Orca plugin

A read-only Agent Ops view inside Orca. It is a right-sidebar panel with three tabs,
a status bar count and a worker that counts which tools agents use. The full Agent Ops program
stays the place for everything else.

- **Bots:** needs you, stuck, one entry per bot with its open items and what each waits on,
  live workspaces (click to show one), tool and MCP use, and tokens per workspace.
  Green dots mark clear status, yellow marks work underway or waiting, and orange marks items
  that need you or are stuck. Hover an item title to read it in full, or select an item to see its context.
- **Problems:** mistakes grouped by cause (this week, last week, 30 days, recurring), recent
  mistakes, and items closed as done in the last 7 days without proof.
- **Tasks:** the newest open plans in the Tasks folder and the configured read-only repository
  task lists as a table or a tree, with up to 100 entries. A repository list is marked Read-only;
  its status comes from its newest section, as in the app, and a list that cannot be read is
  named with the reason (Not found, Too large). Select a plan (or open it in the tree)
  to read its steps, or double-click to show the
  plan's workspace. Orca drops a panel push over 256 KiB, so the snapshot carries no steps: the
  panel asks the worker for them with `plan.steps` when a plan is opened, and the worker trims
  the snapshot to stay under the limit.
- **Open Agent Ops** starts the installed program from `%LOCALAPPDATA%\Programs\AgentOps`, or from an older
  install folder, and says so in the panel when it is not there.
- A bot Orca cannot read keeps its last data and is marked **Out of date**; a bot on another Orca server is
  marked with the server's name. Neither stops the others.
- **Status bar:** "3 need you · 1 stuck". Clicking it shows or hides the
  right sidebar (Orca has no way to open one plugin panel); pick the gauge tab for Agent Ops.

## What it reads, and how

| Data | Source |
| --- | --- |
| Bots and items | the `orca` program with fixed read verbs (`bot list`, `bot item list --bot <uuid> --all --limit 100`), no shell, 10 s timeout, 8 MiB limit, the same calls as the app |
| Tasks, mistakes, proofs | Agent Ops' `config.json` (`tasksDir`, `readOnlyTaskSources`, and `agentDataDir`), plan `.md` files (256 KiB cap), configured `Task list.md` files (4 MiB cap), and JSONL logs. Task-list files and their parents cannot be links. |
| Live workspaces | host API `workspace.list` (`workspace:read`) |
| Tokens | host API `agent.listSessions` (`history:read`): message and token counts, never the conversation |
| Tool use | the `agent.tool.after` hook, observe only. Only the tool name, its kind and the agent kind are kept; for the Skill tool, the skill name. Never the input or output |
| Jump to a workspace | host API `workspace.open` (`workspace:write`) |

It never uses `agent.tool.before` or `agent.prompt.before`, and it changes nothing except its own
storage (tool counts and the last snapshot).

## Develop

Orca loads the TypeScript as is; there is no build. The dev tools need Node.js 24 (see the
repository's `.nvmrc`) and the `orca` CLI on PATH, then from this folder:

```sh
npm install
npm run typecheck   # tsc against the typings `orca plugin types .` writes to .orca/types
npm test            # orca plugin test .  (synthetic data only)
npm run check       # orca plugin check . (renders src/panel.check.ts scenarios)
npm run validate    # orca plugin validate .
orca plugin dev load .   # load for a test; needs --approve <fingerprint>
```

Installing it (`orca plugin install`) needs your approval in Orca.
