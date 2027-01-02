#!/usr/bin/env node
// Smoke test of the unpacked packaged app (dist/electron/win-unpacked), in an
// isolated data folder. It never runs the installer or uninstaller and never
// writes the registry, the Start menu or %LOCALAPPDATA%\Programs.
//   1. Package contents: app.asar holds only out/, package.json and the runtime
//      packages (electron-updater and its dependencies); resources hold the
//      skill, the legacy stubs and app-update.yml for the public GitHub feed.
//   2. The app starts with AGENT_OPS_DATA_DIR set to a temporary folder, opens
//      the ledger and reports the packaged version and that data folder.
// Usage: node scripts/release/smoke-packaged.mjs [path to win-unpacked] [--dir]
// --dir checks an unpacked-only build, which has no installer update metadata.
import { listPackage, extractFile } from '@electron/asar';
import { _electron as electron } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const dirOnly = process.argv.includes('--dir');
const unpacked = resolve(process.argv.slice(2).find((arg) => arg !== '--dir') ?? join('dist', 'electron', 'win-unpacked'));
const exe = join(unpacked, 'agent-ops-app.exe');
const resources = join(unpacked, 'resources');
const failures = [];
const check = (ok, text) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) failures.push(text);
};

const cli = join(unpacked, 'agent-ops.exe');
check(existsSync(exe), `executable ${exe}`);
check(existsSync(cli), 'start file agent-ops.exe');
const asarFile = join(resources, 'app.asar');
check(existsSync(asarFile), 'app.asar (asar packing on)');
const entries = listPackage(asarFile, { isPack: false }).map((e) => e.replaceAll('\\', '/'));
check(entries.includes('/out/main/index.cjs'), 'main bundle packed');
check(entries.includes('/out/main/cli.cjs'), 'command part packed');
check(entries.includes('/out/preload/index.cjs'), 'preload bundle packed');
check(entries.includes('/out/renderer/index.html'), 'renderer packed');
check(entries.includes('/out/renderer/fonts/Geist-Variable.woff2'), 'Geist font packed');
check(entries.includes('/out/renderer/fonts/Geist-OFL.txt'), 'Geist font license packed');
check(entries.includes('/node_modules/electron-updater/package.json'), 'electron-updater packed');
check(!entries.some((e) => e.startsWith('/src/')), 'no TypeScript sources packed');
check(!entries.some((e) => e.endsWith('.map')), 'no source maps packed');
const modules = new Set(
  entries
    .filter((e) => e.startsWith('/node_modules/'))
    .map((e) => e.split('/')[2])
    .filter(Boolean),
);
for (const bundled of ['react', 'react-dom', 'react-router-dom', 'electron', 'electron-builder', 'vite', 'typescript']) {
  check(!modules.has(bundled), `${bundled} not packed`);
}
console.log(`     packed runtime packages: ${[...modules].sort().join(', ')}`);
const metadata = JSON.parse(extractFile(asarFile, 'package.json').toString('utf8'));
check(/^\d+\.\d+\.\d+(-dev\.\d+)?$/.test(metadata.version), `packaged version ${metadata.version}`);

check(existsSync(join(resources, 'skills', 'task-plan', 'SKILL.md')), 'task-plan skill resource');
for (const icon of ['app.ico', 'app.png', 'app-light.ico', 'app-light.png', 'app-dark.ico', 'app-dark.png']) {
  const file = join(resources, 'icons', icon);
  check(existsSync(file) && statSync(file).size > 0, `native icon resource ${icon}`);
}
for (const stub of ['task-sync.mjs', 'task-report.mjs']) {
  check(existsSync(join(resources, 'legacy-stubs', stub)), `legacy stub ${stub}`);
}
{
  // The process/path helper the app shares with the installer, byte for byte.
  const helper = join(resources, 'installer-helper.ps1');
  check(
    existsSync(helper) && readFileSync(helper).equals(readFileSync(resolve('build', 'installer-helper.ps1'))),
    'installer helper resource matches build/installer-helper.ps1',
  );
}
const feed = join(resources, 'app-update.yml');
if (existsSync(feed)) {
  const text = readFileSync(feed, 'utf8');
  check(/provider: github/.test(text) && /owner: krik-it-dept/.test(text) && /repo: agent-ops/.test(text), 'app-update.yml points at krik-it-dept/agent-ops on GitHub');
} else if (dirOnly) {
  console.log('skip app-update.yml: unpacked-only build (--dir), no NSIS artifact was built');
} else {
  check(false, 'app-update.yml (build the installer, not --dir)');
}

const temp = mkdtempSync(join(tmpdir(), 'agent-ops-packaged-smoke-'));
const env = Object.fromEntries(
  Object.entries({
    ...process.env,
    AGENT_OPS_DATA_DIR: temp,
    USERPROFILE: join(temp, 'profile'),
    LOCALAPPDATA: join(temp, 'profile', 'AppData', 'Local'),
    APPDATA: join(temp, 'profile', 'AppData', 'Roaming'),
    AGENT_OPS_UI_FIXTURES: '1', // Packaged builds must ignore this development flag.
  }).filter(([, v]) => v !== undefined),
);
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_RENDERER_URL;
// Electron's Windows startup requires these profile roots to exist before main runs.
// They belong to this temporary test profile, never to the real user profile.
for (const folder of [env.USERPROFILE, env.LOCALAPPDATA, env.APPDATA]) mkdirSync(folder, { recursive: true });
let app;
try {
  app = await electron.launch({ executablePath: exe, args: [], env, timeout: 60_000 });
  const page = await app.firstWindow();
  await page.getByRole('dialog', { name: 'Agent Ops setup' }).waitFor({ timeout: 30_000 });
  check(true, 'first-run setup opens');
  // An accented plan name proves the bundled Geist covers Vietnamese glyphs.
  const accentedPlanName = 'Kế hoạch cũ';
  check(await page.evaluate(async (name) => {
    await document.fonts.ready;
    return document.fonts.check('13px Geist', name);
  }, accentedPlanName), 'bundled Geist font loads with strict CSP');
  const result = await page.evaluate(() => window.agentOps.app.getInfo({}));
  if (!result.ok) throw new Error(result.error.message);
  const info = result.value;
  check(info.version === metadata.version, `app reports version ${info.version}`);
  check(info.dataDir === temp, 'app uses the isolated data folder');
  const packaged = await app.evaluate(({ app: electronApp }) => electronApp.isPackaged);
  check(packaged === true, 'app runs as a packaged app');
  check(info.sampleModeAllowed === false, 'packaged sample mode is disabled despite the flag');
  await page.getByRole('button', { name: 'Set up later', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Skip setup?' }).getByRole('button', { name: 'Skip', exact: true }).click();
  // Today is the home view at `/` (see viewTitle in src/renderer/routes.ts).
  await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
  check(true, 'the real ledger opens on Today after setup');
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    return window.loadURL(window.webContents.getURL().split('#')[0] + '#/summary?fixture=demo');
  });
  await page.getByRole('heading', { name: 'Summary', exact: true }).waitFor();
  check(await page.getByText('Sample workspace', { exact: true }).count() === 0, 'sample URL cannot replace packaged data');
  await app.close(); app = undefined;
  const snapshot = (root) => {
    const files = {};
    const walk = (folder, prefix = '') => {
      for (const name of readdirSync(folder).sort()) {
        const file = join(folder, name), key = prefix + name;
        if (statSync(file).isDirectory()) { files[key + '/'] = 'directory'; walk(file, key + '/'); }
        else files[key] = readFileSync(file).toString('base64');
      }
    };
    walk(root); return JSON.stringify(files);
  };
  const before = snapshot(temp);
  const health = spawnSync(cli, ['--health-check'], { env, windowsHide: true, encoding: 'utf8', timeout: 10000 });
  check(health.status === 0, `packaged health exits 0: ${health.status === 0 ? '' : health.stdout || health.stderr || health.error?.message || ''}`);
  const lines = health.stdout?.trim().split(/\r?\n/) ?? [];
  check(lines.length === 1, 'packaged health prints one JSON line');
  const receipt = JSON.parse(lines[0] || '{}');
  check(receipt.kind === 'agent-ops-health' && receipt.ok === true && receipt.version === metadata.version, 'packaged health verifies config and resources');
  check(snapshot(temp) === before, 'packaged health leaves the temporary data folder unchanged');

  // Commands: a link in any place is saved, the start file leaves Temp empty, and
  // a reader that closes early ends the command quietly.
  const own = join(temp, 'temp');
  mkdirSync(own);
  const commandEnv = { ...env, TEMP: own, TMP: own };
  const run = (file, args) => spawnSync(file, args, { env: commandEnv, windowsHide: true, encoding: 'utf8', timeout: 120000 });
  const link = ['--ref', 'https://example.com/a?b=c&d=e'], item = ['--item', '7', '--kind', 'live-url'], note = ['--note', 'Lỗi: "đã sửa" 100% & xong'];
  for (const [place, order] of [['first', [link, item, note]], ['in the middle', [item, link, note]], ['last', [item, note, link]]]) {
    const saved = run(cli, ['--proof', ...order.flat()]);
    check(saved.status === 0 && /^p-[0-9a-f-]{36}\r?\n$/.test(saved.stdout), `proof with the link ${place} is saved ${saved.stderr}`);
  }
  const shown = run(cli, ['--proof', '--show', '--item', '7']);
  check((shown.stdout.match(/https:\/\/example\.com\/a\?b=c&d=e \(Lỗi: "đã sửa" 100% & xong\)/g) ?? []).length === 3, 'every character of the link and the note arrives');
  check(readdirSync(own).length === 0, `commands leave nothing in Temp ${readdirSync(own).join(', ')}`);
  // Without the start file a command needs a browser profile: only reused slots.
  const old = run(exe, ['--proof', '--show', '--item', '7']);
  check(old.status === 0 && old.stdout.trim() === shown.stdout.trim(), 'the program file itself still runs commands');
  const before7 = run(cli, ['--item', '7', '--proof', '--show']);
  check(before7.stdout === shown.stdout, 'options before the command count too');
  const log = join(temp, 'mistakes');
  mkdirSync(log, { recursive: true });
  const month = new Date().toISOString().slice(0, 7);
  writeFileSync(join(log, `${month}.jsonl`), Array.from({ length: 400 }, (_, i) => JSON.stringify({
    v: 1, id: `m-${randomUUID()}`, at: new Date(Date.now() - i * 1000).toISOString(), kind: 'logged', bot: { id: '', name: 'Sample' }, agent: '', severity: 'low', cause: 'other',
    what: `Sample ${i} ${'long text '.repeat(40)}`, why: 'Sample', rule: 'Sample', ruleRef: '', item: '', afterDone: false, foundBy: 'self', cwd: '' }) + '\n').join(''));
  for (const [name, file] of [['agent-ops.exe', cli], ['agent-ops-app.exe', exe]]) {
    const started = Date.now();
    const outcome = await new Promise((done) => {
      const child = spawn(file, ['--mistake', '--show', '--limit', '400'], { env: commandEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '', read = '';
      child.stderr.on('data', (d) => (stderr += d));
      child.stdout.once('data', (d) => { read = String(d); child.stdout.destroy(); });
      const timer = setTimeout(() => child.kill(), 60000);
      child.once('exit', (code) => { clearTimeout(timer); done({ code, stderr, read }); });
    });
    check(outcome.code === 0 && outcome.stderr.trim() === '' && outcome.read.length > 0, `${name} ends quietly when the reader closes early (${Date.now() - started} ms) ${outcome.stderr}`);
  }
  check(readdirSync(own).join() === 'agent-ops-command', `the program file leaves only its reused profile folder ${readdirSync(own).join(', ')}`);
} catch (error) {
  check(false, `packaged app run: ${error.message}`);
} finally {
  await app?.close().catch(() => undefined);
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
if (failures.length) {
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log('\nPackaged smoke passed.');
