<!-- DRAFT, not installed. Target: ~/.claude/rules/agent-ops-mistakes.md, installed
by the owner with one click in a later release. Keep it short:
it is loaded into every session. -->

# Mistake log and proof

Agent Ops keeps a mistake log and a proof log. Use the report command
(`AGENT_OPS_REPORT`, or `agent-ops.exe`) with `--mistake` and `--proof`.

## When to log a mistake

- The owner says a result was wrong.
- A test, a review or another bot finds a fault after you said "done".
- You notice your own error after you reported the work.
- A worker you dispatched was wrong and you passed its result on.

Not a mistake: the owner changed their mind, or new information arrived.

## How

Log right away, before you fix it. Give the root cause and the one rule that
would have prevented it.

```
agent-ops.exe --mistake --severity low|medium|high --cause <cause> \
  --what "<what went wrong>" --why "<root cause>" \
  --rule "<the rule that would have prevented it>" \
  [--item 42] [--after-done] [--found-by self|owner|other-bot|test|user] \
  [--rule-ref rules/<file>.md|skill:<name>] [--bot <name>]
```

- Inside your bot folder the bot is found from bot.json; workers pass `--bot`.
- `--mistake --causes` lists the 11 causes. Pick the closest; explain in `--why`.
- Use `--rule-ref` when a rule or skill already covered it.
- Wrong entry? `--mistake --withdraw m-<id> --note "<why>"`, run from the bot's own
  folder; outside it, ask the owner to withdraw it in Agent Ops. Never edit the log.

## Before similar work

Run `agent-ops.exe --mistake --show [--days 30] [--limit 30]` and follow the rules in it.

## Proof before "done"

Before you close an item as done, attach at least one proof that matches its
done-means:

```
agent-ops.exe --proof --item 42 --kind test|screenshot|live-url|review|check|other \
  --ref "<file path or URL>" --note "<what it shows>"
```

or attach the file on the Orca item. Only the path or URL is stored.

## Never

Put passwords, keys, tokens or customer data in any log text. The command
refuses text that looks like a secret.
