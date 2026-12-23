// A hook caller: one hook call every interval until the stop file appears.
// Usage: node hook-loop.mjs <exe> <argsJson> <log.jsonl> <intervalMs> <sessionId> <stopFile>
import { appendFileSync, existsSync } from 'node:fs';
import { callHook } from './hook-call.mjs';
const [exe, argsJson, log, interval, session, stop] = process.argv.slice(2);
const args = JSON.parse(argsJson);
let n = 0, inflight = 0, stopping = false;
const tick = async () => {
  if (stopping) return;
  if (existsSync(stop)) { stopping = true; return; }
  inflight++;
  const seq = n++;
  const event = seq === 0
    ? { hook_event_name: 'SessionStart', session_id: session, cwd: process.cwd(), source: 'startup' }
    : { hook_event_name: 'UserPromptSubmit', session_id: session, cwd: process.cwd(), prompt: 'update test' };
  const rec = await callHook(exe, args, event);
  appendFileSync(log, JSON.stringify({ session, seq, pid: process.pid, ...rec }) + '\n');
  inflight--;
};
const timer = setInterval(() => {
  void tick();
  if (stopping && inflight === 0) { clearInterval(timer); process.exit(0); }
}, Number(interval));
