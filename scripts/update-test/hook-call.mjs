// One hook call, made the way Claude Code makes it: spawn the exe with args (no shell),
// the event JSON on stdin, stdout and stderr piped. Never throws; returns a record.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';

export function callHook(exe, args, event, timeoutMs = 60000, env = process.env) {
  return new Promise((done) => {
    const t0 = Date.now();
    const existed = existsSync(exe);
    let out = '', err = '', error = null, finished = false;
    const finish = (code, signal) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      done({
        t0: new Date(t0).toISOString(), ms: Date.now() - t0, existed, code, signal, error,
        stdoutLen: out.length, stdoutSha: createHash('sha256').update(out).digest('hex').slice(0, 12),
        stderr: err.slice(0, 300),
      });
    };
    let child;
    try {
      child = spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
    } catch (e) { error = String(e.code || e); return finish(null, null); }
    const timer = setTimeout(() => { error = 'timeout'; child.kill(); }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.stdin.on('error', () => {});
    child.on('error', (e) => { error = String(e.code || e); finish(null, null); });
    child.on('close', (code, signal) => finish(code, signal));
    child.stdin.end(JSON.stringify(event));
  });
}
