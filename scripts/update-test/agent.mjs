// Stands for an open agent session: a long-running process that keeps calling hooks every 3 s.
// Usage: node agent.mjs <exe> <argsJson> <log.jsonl> <pidFile> <stopFile>
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { callHook } from './hook-call.mjs';
const [exe, argsJson, log, pidFile, stop] = process.argv.slice(2);
const args = JSON.parse(argsJson);
writeFileSync(pidFile, String(process.pid));
let seq = 0;
const timer = setInterval(async () => {
  if (existsSync(stop)) { clearInterval(timer); process.exit(0); }
  const rec = await callHook(exe, args, { hook_event_name: seq === 0 ? 'SessionStart' : 'UserPromptSubmit', session_id: 'open-agent', cwd: process.cwd() });
  appendFileSync(log, JSON.stringify({ session: 'open-agent', seq: seq++, pid: process.pid, ...rec }) + '\n');
}, 3000);
