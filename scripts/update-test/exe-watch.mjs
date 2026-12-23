// Logs every change of "the hook exe exists", sampled every 20 ms, until the stop file appears.
// Usage: node exe-watch.mjs <exe> <log.jsonl> <stopFile>
import { appendFileSync, existsSync } from 'node:fs';
const [exe, log, stop] = process.argv.slice(2);
let last = null;
const timer = setInterval(() => {
  const now = existsSync(exe);
  if (now !== last) { appendFileSync(log, JSON.stringify({ t: new Date().toISOString(), ms: Date.now(), exists: now }) + '\n'); last = now; }
  if (existsSync(stop)) { clearInterval(timer); process.exit(0); }
}, 20);
