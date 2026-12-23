// Update test, for a THROWAWAY Windows machine only (it installs, replaces and
// uninstalls Agent Ops and edits the registry and user environment).
// Usage: node harness.mjs --mode installer|updater --old <1.4.0 setup.exe> --new <1.4.1 setup.exe> --out <dir>
//   installer: starts the new installer the way electron-updater does (--updated /S --force-run).
//   updater:   points the installed old app at a local update feed and clicks "Update and restart".
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync,
  statSync, writeFileSync, copyFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { callHook } from './hook-call.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name) => process.argv[process.argv.indexOf(`--${name}`) + 1];
const mode = arg('mode');
const oldSetup = resolve(arg('old'));
const newSetup = resolve(arg('new'));
const out = resolve(arg('out'));
mkdirSync(out, { recursive: true });

const local = process.env.LOCALAPPDATA;
const install = join(local, 'Programs', 'AgentOps');
const exe = join(install, 'agent-ops.exe');
const dataDir = join(local, 'AgentOps');
const home = process.env.USERPROFILE;
const claudeSettings = join(home, '.claude', 'settings.json');
const tasks = join(process.env.RUNNER_TEMP ?? process.env.TEMP, 'ao-tasks');
const stopFile = join(out, 'STOP');
const marks = {};
const notes = [];
const errors = [];
const mark = (name) => { marks[name] = Date.now(); log(`mark ${name}`); };
const log = (m) => { const line = `${new Date().toISOString()} ${m}`; console.log(line); appendFileSync(join(out, 'harness.log'), line + '\n'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 120000 });
async function step(name, fn) {
  log(`step ${name}`);
  try { return await fn(); } catch (e) { errors.push(`${name}: ${e.stack || e}`); log(`STEP FAILED ${name}: ${e}`); return undefined; }
}

function agentOpsProcesses() {
  const json = ps(`Get-CimInstance Win32_Process -Filter "Name='agent-ops.exe'" | Select-Object ProcessId,CommandLine,ExecutablePath | ConvertTo-Json -Compress`).trim();
  if (!json) return [];
  const parsed = JSON.parse(json);
  return Array.isArray(parsed) ? parsed : [parsed];
}
const mainProcesses = () => agentOpsProcesses().filter((p) => p.CommandLine && !/--type=|--hook|--health-check|--report|--handoff/.test(p.CommandLine));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

async function health() {
  const res = spawnSync(exe, ['--health-check'], { encoding: 'utf8', timeout: 60000 });
  try { return JSON.parse((res.stdout || '').trim().split(/\r?\n/).pop()); } catch { return { raw: (res.stdout || '') + (res.stderr || ''), code: res.status }; }
}

// ---- hashes -----------------------------------------------------------------
function walk(dir, base = dir, acc = {}) {
  if (!existsSync(dir)) return acc;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, base, acc);
    else {
      let buf;
      try { buf = readFileSync(p); } catch (e) { acc[relative(base, p).replaceAll('\\', '/')] = { len: -1, sha: `unreadable:${e.code}`, head: () => '' }; continue; }
      acc[relative(base, p).replaceAll('\\', '/')] = { len: buf.length, sha: createHash('sha256').update(buf).digest('hex'), head: (n) => createHash('sha256').update(buf.subarray(0, n)).digest('hex') };
    }
  }
  return acc;
}
const snapshot = () => ({ data: walk(dataDir), tasks: walk(tasks), claude: existsSync(claudeSettings) ? readFileSync(claudeSettings, 'utf8') : null });
function compare(a, b, label, appendOnly = /^(sessions|logs|runs)\//) {
  const rows = { changed: [], removed: [], added: [], appended: [], same: 0 };
  for (const [k, v] of Object.entries(a)) {
    const w = b[k];
    if (!w) rows.removed.push(k);
    else if (w.sha === v.sha) rows.same++;
    else if (appendOnly.test(k) && w.len >= v.len && w.head(v.len) === v.sha) rows.appended.push(k);
    else rows.changed.push(k);
  }
  for (const k of Object.keys(b)) if (!a[k]) rows.added.push(k);
  return { label, ...rows };
}

// ---- setup ------------------------------------------------------------------
function installerRun(file, args, label) {
  const t0 = Date.now();
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 300000 });
  const rec = { label, args, code: r.status, ms: Date.now() - t0 };
  log(`installer ${JSON.stringify(rec)}`);
  return rec;
}
function startApp(extra = []) {
  const child = spawn(exe, extra, { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  return child.pid;
}
function hookArgs() {
  try {
    const s = JSON.parse(readFileSync(claudeSettings, 'utf8'));
    const group = s.hooks?.UserPromptSubmit?.[0]?.hooks?.[0] ?? s.hooks?.SessionStart?.[0]?.hooks?.[0];
    if (group?.command && Array.isArray(group.args)) return { command: group.command, args: group.args, from: 'Claude Code settings written by the app' };
  } catch { /* fall through */ }
  return { command: exe, args: ['--hook', 'agent-ops-hooks-v1'], from: 'built by hand (the app wrote no hooks), same form as the app writes' };
}

async function waitFor(what, fn, timeoutMs, stepMs = 500) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    let v; try { v = await fn(); } catch { v = false; }
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await sleep(stepMs);
  }
}

// ---- local update feed (updater mode) -----------------------------------------
function serveFeed(dir, port) {
  const server = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/+/, '');
    const file = join(dir, name);
    appendFileSync(join(out, 'feed-requests.log'), `${new Date().toISOString()} ${req.method} ${req.url} range=${req.headers.range ?? '-'}\n`);
    if (!name || name.includes('..') || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Length': statSync(file).size, 'Content-Type': 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}

function clickUpdateAndRestart() {
  return ps(`
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Update and restart')
$el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
if ($null -eq $el) { 'notfound'; exit 0 }
try { $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); 'invoked' } catch { 'invoke-failed ' + $_ }
`).trim();
}

// ---- main -------------------------------------------------------------------
const result = { mode, runner: process.env.RUNNER_OS, steps: {} };
let args, hookCmd;
const loops = [];

await step('prepare sample data', () => {
  mkdirSync(join(tasks, 'sample-ws'), { recursive: true });
  writeFileSync(join(tasks, 'sample-ws', 'plan-one.md'), 'Agent: Claude\nStatus: Implementing\n## M1: Build\n- [doing] Sample step <!-- Executors: Codex -->\n');
  writeFileSync(join(tasks, 'sample-ws', 'plan-two.md'), 'Agent: Codex\nStatus: Planning\n## M1: Think\n- [todo] Another step\n');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ version: 1, setupComplete: true, tasksDir: tasks, projects: [] }, null, 2));
  mkdirSync(dirname(claudeSettings), { recursive: true });
  writeFileSync(claudeSettings, JSON.stringify({ model: 'sample', unrelatedKey: { keep: true } }, null, 2));
  if (!existsSync(join(dataDir, 'config.json'))) throw new Error('config not written');
});

await step('install 1.4.0 (published installer)', () => {
  result.steps.install140 = installerRun(oldSetup, ['/S'], 'install 1.4.0');
  if (!existsSync(exe)) throw new Error('1.4.0 exe missing after install');
});

let feed;
await step('start 1.4.0', async () => {
  if (mode === 'updater') {
    // The packaged app reads its update source from resources/app-update.yml: point it at a local feed.
    const feedDir = join(out, 'feed');
    mkdirSync(feedDir, { recursive: true });
    const base = newSetup.replace(/\.exe$/, '');
    copyFileSync(newSetup, join(feedDir, 'agent-ops-setup-1.4.1.exe'));
    if (existsSync(base + '.exe.blockmap')) copyFileSync(base + '.exe.blockmap', join(feedDir, 'agent-ops-setup-1.4.1.exe.blockmap'));
    copyFileSync(join(dirname(newSetup), 'latest.yml'), join(feedDir, 'latest.yml'));
    feed = await serveFeed(feedDir, 8765);
    writeFileSync(join(install, 'resources', 'app-update.yml'), 'provider: generic\nurl: http://127.0.0.1:8765\nupdaterCacheDirName: agent-ops-updater\n');
    result.steps.feedEdited = true;
  }
  startApp(mode === 'updater' ? ['--force-renderer-accessibility'] : []);
  await waitFor('1.4.0 main process', () => mainProcesses().length > 0, 60000);
  await sleep(12000);
  result.steps.health140 = await health();
  result.steps.mainBefore = mainProcesses().map((p) => p.ProcessId);
});

await step('record hook command', () => {
  hookCmd = hookArgs();
  args = hookCmd.args;
  result.steps.hookCommand = hookCmd;
  log(`hook command from: ${hookCmd.from}: ${JSON.stringify(hookCmd)}`);
});

let snap0;
await step('hash before', () => { snap0 = snapshot(); result.steps.filesBefore = Object.keys(snap0.data).length + Object.keys(snap0.tasks).length; });

await step('start hook loops', async () => {
  const j = JSON.stringify(args);
  const run = (script, argv) => { const c = spawn(process.execPath, [join(here, script), ...argv], { detached: true, stdio: 'ignore', windowsHide: true }); c.unref(); loops.push(c.pid); return c.pid; };
  run('exe-watch.mjs', [exe, join(out, 'exe-watch.jsonl'), stopFile]);
  run('hook-loop.mjs', [hookCmd.command, j, join(out, 'hooks-loop.jsonl'), '1000', 'loop-1s', stopFile]);
  run('agent.mjs', [hookCmd.command, j, join(out, 'hooks-agent.jsonl'), join(out, 'agent.pid'), stopFile]);
  await sleep(15000);
  result.steps.agentPid = Number(readFileSync(join(out, 'agent.pid'), 'utf8'));
});

await step('update to 1.4.1', async () => {
  mark('updateStart');
  if (mode === 'installer') {
    // electron-updater: spawn(installer, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' })
    const c = spawn(newSetup, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' });
    c.on('error', (e) => errors.push(`installer spawn: ${e}`));
    c.unref();
    result.steps.installerPid = c.pid;
  } else {
    let clicked = 'notfound';
    const end = Date.now() + 90000;
    while (clicked !== 'invoked' && Date.now() < end) { clicked = clickUpdateAndRestart(); log(`click: ${clicked}`); if (clicked !== 'invoked') await sleep(3000); }
    result.steps.click = clicked;
    mark('clicked');
    if (clicked !== 'invoked') throw new Error('Update and restart could not be clicked');
  }
  // Ready: a new main process exists whose exe reports 1.4.1.
  const oldMain = new Set(result.steps.mainBefore);
  await waitFor('1.4.1 app running', () => mainProcesses().some((p) => !oldMain.has(p.ProcessId)), 240000, 1000);
  mark('newAppRunning');
  await sleep(15000);
  mark('settled');
  result.steps.health141 = await health();
  result.steps.mainAfter = mainProcesses().map((p) => p.ProcessId);
});

await step('agent survived, hash after', () => {
  result.steps.agentStillAlive = alive(result.steps.agentPid);
  const snap1 = snapshot();
  result.steps.compare = compare({ ...snap0.data }, { ...snap1.data }, 'data folder');
  result.steps.compareTasks = compare(snap0.tasks, snap1.tasks, 'plans', /^$/);
  result.steps.claudeSettingsSame = snap0.claude === snap1.claude;
  result.steps.configSha = { before: snap0.data['config.json']?.sha, after: snap1.data['config.json']?.sha };
});

await step('stop loops', async () => {
  writeFileSync(stopFile, 'stop');
  await sleep(6000);
  result.steps.agentExitedOnStop = !alive(result.steps.agentPid);
});

await step('100 hook calls on installed 1.4.1', async () => {
  const tmp = process.env.TEMP;
  const leftovers = () => readdirSync(tmp).filter((n) => /^agent-ops-report-/.test(n));
  const before = leftovers();
  const ev = (i) => ({ hook_event_name: 'UserPromptSubmit', session_id: `hundred-${i % 7}`, cwd: tmp, prompt: 'x' });
  const recs = [];
  for (let i = 0; i < 40; i++) recs.push(await callHook(hookCmd.command, args, ev(i)));
  for (const w of [5, 5, 10, 10, 10, 10, 10]) recs.push(...(await Promise.all(Array.from({ length: w }, (_, i) => callHook(hookCmd.command, args, ev(i))))));
  await sleep(3000);
  const after = leftovers();
  const parent = join(tmp, 'agent-ops-command');
  result.steps.hundred = {
    calls: recs.length, nonZero: recs.filter((r) => r.code !== 0).length, errors: recs.filter((r) => r.error).length,
    distinctStdout: new Set(recs.map((r) => r.stdoutSha)).size, nonEmptyStderr: recs.filter((r) => r.stderr).length,
    maxMs: Math.max(...recs.map((r) => r.ms)), avgMs: Math.round(recs.reduce((a, r) => a + r.ms, 0) / recs.length),
    reportFoldersBefore: before.length, reportFoldersAfter: after.length, newReportFolders: after.filter((n) => !before.includes(n)).length,
    slots: existsSync(parent) ? readdirSync(parent).filter((n) => /^slot-\d+$/.test(n)).length : null,
  };
  writeFileSync(join(out, 'hooks-hundred.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n'));
});

await step('way back: 1.4.0 installer over 1.4.1', async () => {
  const before = snapshot();
  mark('rollbackStart');
  result.steps.rollbackInstall = installerRun(oldSetup, ['/S'], 'install 1.4.0 over 1.4.1');
  mark('rollbackEnd');
  await sleep(3000);
  if (mainProcesses().length === 0) startApp();
  await waitFor('main process after rollback', () => mainProcesses().length > 0, 60000);
  await sleep(10000);
  result.steps.healthRollback = await health();
  const after = snapshot();
  result.steps.compareRollback = compare(before.data, after.data, 'data folder after rollback');
  result.steps.configSameAfterRollback = before.data['config.json']?.sha === after.data['config.json']?.sha;
});

// ---- analysis ---------------------------------------------------------------
function readJsonl(file) { return existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : []; }
const phase = (t) => (t < marks.updateStart ? 'before' : t < (marks.newAppRunning ?? Infinity) ? 'during' : t < (marks.settled ?? Infinity) ? 'just after' : 'after');
function analyse(file) {
  const rows = readJsonl(file).map((r) => ({ ...r, tms: Date.parse(r.t0) }));
  const by = {};
  for (const r of rows) {
    const p = phase(r.tms);
    const b = (by[p] ??= { calls: 0, failures: [], maxMs: 0, sumMs: 0 });
    b.calls++; b.sumMs += r.ms; b.maxMs = Math.max(b.maxMs, r.ms);
    if (r.code !== 0 || r.error || r.stderr) b.failures.push({ t0: r.t0, ms: r.ms, code: r.code, signal: r.signal, error: r.error, stderr: r.stderr, existed: r.existed });
  }
  for (const b of Object.values(by)) { b.avgMs = b.calls ? Math.round(b.sumMs / b.calls) : 0; delete b.sumMs; }
  const longest = rows.slice().sort((a, b) => b.ms - a.ms).slice(0, 3).map((r) => ({ t0: r.t0, ms: r.ms, code: r.code, phase: phase(r.tms) }));
  return { total: rows.length, by, longest, stdoutShas: [...new Set(rows.map((r) => r.stdoutSha))].length };
}
result.marks = Object.fromEntries(Object.entries(marks).map(([k, v]) => [k, new Date(v).toISOString()]));
result.loop = analyse(join(out, 'hooks-loop.jsonl'));
result.agent = analyse(join(out, 'hooks-agent.jsonl'));
{
  const w = readJsonl(join(out, 'exe-watch.jsonl'));
  const gaps = [];
  for (let i = 0; i < w.length; i++) if (!w[i].exists) gaps.push({ from: new Date(w[i].ms).toISOString(), ms: w[i + 1] ? w[i + 1].ms - w[i].ms : null });
  result.exeMissingGaps = gaps;
}
result.errors = errors;
writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2));
const md = [`## Update test (${mode})`, '', '```json', JSON.stringify(result, null, 2), '```'].join('\n');
writeFileSync(join(out, 'summary.md'), md);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
feed?.close();
process.exit(errors.length ? 1 : 0);
