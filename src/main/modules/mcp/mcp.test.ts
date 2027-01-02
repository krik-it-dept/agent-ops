import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotsResponse } from '../../../shared/contracts';
import { put, tempDir } from '../../lib/safe-io/test-helpers';
import { narrowApproved, readApproved } from './approved';
import { JsonError, narrowJson, NarrowJson } from './json';
import { approvedMcpFile, mcpCacheFile } from './paths';
import {
  argScanner,
  argSecrets,
  commandName,
  serverFacts,
  urlScanner,
  type ArgInfo,
} from './secrets';
import { CACHE_MAX_BYTES, McpService, shouldHave } from './service';
import { clearGitCache, readConfigs, type ReadInput } from './sources';
import { parseToml, readCodexToml, TomlError } from './toml';
import {
  narrowTools,
  problemCategory,
  toolsPolicy,
  type ToolsRunner,
} from './tools';

const CANARY = 'CANARY-mcp-7f3e9a1c-secret';
const ALPHA = '11111111-1111-4111-8111-111111111111';
const BETA = '22222222-2222-4222-8222-222222222222';
const GAMMA = '33333333-3333-4333-8333-333333333333';
const PROFILE = 'aaaaaaaa-0000-4000-8000-000000000001';

const scan = (
  s: { push(t: string): void; result(): unknown },
  text: string,
) => {
  s.push(text);
  return s.result();
};

/** No canary, no URL user info, no bearer token anywhere in the value. */
function clean(value: unknown) {
  const text = JSON.stringify(value);
  expect(text).not.toContain(CANARY);
  expect(text).not.toMatch(/u:p@|Bearer |CANARY/i);
}

afterEach(() => clearGitCache());

/** A real repository: the check asks git, so the tests do too. */
function git(dir: string, ...args: string[]) {
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args],
    { cwd: dir, windowsHide: true, stdio: 'ignore' },
  );
}

describe('streaming JSON narrower', () => {
  const keepAll = { wanted: () => true, string: () => 'keep' as const };

  it('gives the same result for any chunking', () => {
    const text = JSON.stringify({
      a: [1, -2.5e3, true, null, 'x\u00e9\n"'],
      b: { c: '\\u0041' },
    });
    const whole = narrowJson(text, keepAll);
    const parser = new NarrowJson(keepAll);
    for (const c of text) parser.write(c);
    expect(parser.end()).toEqual(whole);
    expect(whole).toEqual(JSON.parse(text));
  });

  it('refuses malformed JSON and does not let __proto__ change objects', () => {
    for (const bad of [
      '{',
      '{"a":}',
      '[1,]',
      '{"a" 1}',
      '"x',
      'tru',
      '{}{}',
      '{"a":1,}',
    ])
      expect(() => narrowJson(bad, keepAll)).toThrow(JsonError);
    const value = narrowJson('{"__proto__":{"polluted":1}}', keepAll) as Record<
      string,
      unknown
    >;
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(value)).toEqual(['__proto__']);
  });

  it('never stores a string the policy skips', () => {
    const value = narrowJson(
      JSON.stringify({ keep: 'yes', drop: CANARY, deep: { x: CANARY } }),
      {
        wanted: (p) => p.length === 0 || p[0] !== 'deep',
        string: (p) => (p[0] === 'keep' ? 'keep' : 'presence'),
      },
    );
    expect(value).toEqual({ keep: 'yes', drop: '' });
  });
});

describe('scanners', () => {
  it('flags numeric env values as literals', () => {
    expect(
      serverFacts({
        command: 'node',
        env: { API_TOKEN: 123456, PORT: 8080, REF: 'REF' },
        headers: { 'X-Auth': 99 },
      }).secrets,
    ).toEqual(['env API_TOKEN', 'headers X-Auth']);
  });

  it('keeps the program name only', () => {
    expect(scan(commandName(), `C:/tools/${CANARY}/db.exe`)).toBe('db.exe');
    expect(scan(commandName(), 'C:\\Program Files\\nodejs\\node.exe')).toBe(
      'node.exe',
    );
    expect(scan(commandName(), `npx -y @scope/pkg --token ${CANARY}`)).toBe(
      'npx',
    );
    expect(scan(commandName(), `C:/x/db.exe --url https://h/${CANARY}`)).toBe(
      'db.exe',
    );
    expect(scan(commandName(), 'npx')).toBe('npx');
    expect(scan(commandName(), 'node.exe')).toBe('node.exe');
  });

  it('keeps the URL host and drops user info and query values', () => {
    const info = scan(
      urlScanner(),
      `https://u:${CANARY}@Host.Example.test:8443/mcp?key=${CANARY}&page=2`,
    );
    expect(info).toEqual({
      host: 'host.example.test',
      userinfo: true,
      query: ['key'],
    });
    clean(info);
    expect(scan(urlScanner(), 'https://u:p@host/sse')).toEqual({
      host: 'host',
      userinfo: true,
      query: [],
    });
    // Only a numeric port is a port; anything else after the host is dropped.
    for (const [url, host] of [
      ['https://Host.test:8443/x', 'host.test'],
      ['https://host.test:/x', 'host.test'],
      ['https://host.test:abc/x', 'host.test'],
      [`https://host.test:${CANARY}/x`, 'host.test'],
      ['http://127.0.0.1:3000', '127.0.0.1'],
      ['http://[::1]:8080/mcp', '::1'],
      ['http://[::1]/mcp', '::1'],
    ] as const) {
      const info = scan(urlScanner(), url) as { host: string };
      expect(info.host).toBe(host);
      clean(info);
    }
    expect(scan(urlScanner(), 'not a url')).toEqual({
      host: '',
      userinfo: false,
      query: [],
    });
  });

  it('finds secrets in arguments by flag name only', () => {
    const args = (list: string[]) =>
      list.map((a) => scan(argScanner(), a) as ArgInfo);
    expect(argSecrets(args([`--api-key=${CANARY}`]))).toEqual([
      'args --api-key',
    ]);
    expect(argSecrets(args(['-y', 'pkg', '--access-token', CANARY]))).toEqual([
      'args --access-token',
    ]);
    expect(
      argSecrets(args([`https://u:${CANARY}@h.test/x?token=${CANARY}`])),
    ).toEqual(['args URL user info', 'args URL ?token']);
    expect(
      argSecrets(args(['--header', `Authorization: Bearer ${CANARY}`])),
    ).toEqual(['args Bearer']);
    expect(argSecrets(args(['-y', 'pkg', '--port', '8080']))).toEqual([]);
    // A flag's inline value is scanned like a URL argument.
    expect(
      argSecrets(
        args([
          'mcp-remote',
          `--url=https://u:${CANARY}@h.test/mcp?api_key=${CANARY}`,
        ]),
      ),
    ).toEqual(['args URL user info', 'args URL ?api_key']);
    // `-e NAME=value` and a header-shaped `Name: value`, by name only.
    expect(
      argSecrets(
        args(['run', '-e', `GITHUB_TOKEN=${CANARY}`, '-e', 'LOG_LEVEL=debug']),
      ),
    ).toEqual(['args GITHUB_TOKEN']);
    expect(argSecrets(args(['--header', `X-Api-Key: ${CANARY}`]))).toEqual([
      'args X-Api-Key',
    ]);
    // A reference or an empty value is not inline.
    expect(
      argSecrets(
        args([
          '-e',
          'GITHUB_TOKEN=',
          '-e',
          'API_KEY=${API_KEY}',
          'https://h.test/x',
        ]),
      ),
    ).toEqual([]);
    clean(args([`--api-key=${CANARY}`, CANARY]));
  });
});

describe('Codex TOML', () => {
  const toml = `
model = "x"
notify = ["a", "b"]
[projects.'c:\\sample-app']
trust_level = "trusted"
[mcp_servers.chat]
command = "C:\\\\tools\\\\${CANARY}\\\\chat.exe"
args = [
  "-y",   # comment
  "--api-key=${CANARY}",
]
startup_timeout_sec = 30
[mcp_servers.chat.env]
CHAT_TOKEN = "${CANARY}"
HOME_DIR = '$HOME'
[mcp_servers."remote one"]
url = "https://u:p@codex.example.test/mcp"
http_headers = { Authorization = "Bearer ${CANARY}" }
enabled = false
[mcp_servers.multi]
command = """npx"""
args = ['''--access-token''', "${CANARY}"]
`;

  it('reads MCP servers and projects, narrowed', () => {
    const config = readCodexToml(toml);
    clean(config);
    expect(Object.keys(config.servers)).toEqual([
      'chat',
      'remote one',
      'multi',
    ]);
    expect(config.servers.chat).toMatchObject({
      command: 'chat.exe',
      env: { CHAT_TOKEN: 'literal', HOME_DIR: 'ref' },
    });
    expect(config.servers['remote one']).toMatchObject({
      url: { host: 'codex.example.test', userinfo: true },
      headers: { Authorization: 'literal' },
      enabled: false,
    });
    expect(config.projects).toEqual(['c:\\sample-app']);
  });

  it('flags numeric env values and inline token keys as secrets, by name only', () => {
    const config = readCodexToml(`
[mcp_servers.a]
url = "https://a.example.test/mcp"
bearer_token = "${CANARY}"
bearer_token_env_var = "A_TOKEN"
api_key = 123456
client_secret = "$SECRET"
startup_timeout_sec = 30
[mcp_servers.a.env]
PIN_TOKEN = 123456
PORT = 8080
[mcp_servers.b]
command = "npx"
access_key = "${CANARY}"
`);
    clean(config);
    const a = serverFacts(config.servers.a!);
    expect(a.secrets).toEqual([
      'env PIN_TOKEN',
      'config bearer_token',
      'config api_key',
    ]);
    expect(serverFacts(config.servers.b!).secrets).toEqual([
      'config access_key',
    ]);
    expect(a.target).toBe('a.example.test');
  });

  it('refuses malformed TOML', () => {
    for (const bad of [
      '[mcp_servers.x',
      'a = ',
      'a = "x',
      'a = [1, 2',
      '= 1',
      'a = 1 b = 2',
    ])
      expect(() => parseToml(bad)).toThrow(TomlError);
  });
});

/** A temporary home folder with every kind of config file, full of canaries. */
function fakeHome(dir: string) {
  const home = path.join(dir, 'home');
  const roaming = path.join(home, 'AppData', 'Roaming');
  const repo = path.join(dir, 'repo');
  const bot = path.join(home, '.orca', 'bots', 'alpha');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  put(
    path.join(home, '.claude.json'),
    JSON.stringify({
      oauthAccount: { accessToken: CANARY },
      mcpServers: {
        'chrome-devtools': {
          type: 'stdio',
          command: `C:/tools/${CANARY}/chrome.exe`,
          args: ['--token', CANARY],
          env: { API_TOKEN: CANARY, PLAIN: 'x' },
        },
      },
      projects: {
        [repo]: {
          allowedTools: [CANARY],
          mcpServers: {
            remote: {
              type: 'http',
              url: `https://u:${CANARY}@db.example.test/mcp?key=${CANARY}`,
            },
          },
        },
      },
    }),
  );
  put(
    path.join(repo, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        'supabase-mcp-server': {
          command: 'npx',
          args: [
            '-y',
            '@supabase/mcp-server-supabase',
            '--access-token',
            CANARY,
          ],
          env: { SUPABASE_ACCESS_TOKEN: CANARY },
        },
      },
    }),
  );
  git(repo, 'add', '.mcp.json');
  put(
    path.join(bot, '.mcp.json'),
    JSON.stringify({
      mcpServers: { 'bot-tool': { command: 'node', env: { KEY: '${KEY}' } } },
    }),
  );
  const profileHome = path.join(
    roaming,
    'orca',
    'claude-profiles',
    PROFILE,
    'home',
  );
  put(
    path.join(profileHome, '.claude.json'),
    JSON.stringify({ mcpServers: { 'chrome-devtools': { command: 'npx' } } }),
  );
  put(
    path.join(roaming, 'orca', 'claude-profiles', 'selected-host'),
    path.join(roaming, 'orca', 'claude-profiles', PROFILE),
  );
  put(
    path.join(profileHome, 'settings.json'),
    JSON.stringify({
      env: { SECRET: CANARY },
      enabledPlugins: { 'deploy@market': true, 'notes@market': false },
    }),
  );
  put(
    path.join(profileHome, 'mcp-needs-auth-cache.json'),
    JSON.stringify({ 'plugin:deploy:deploy': { timestamp: 1, id: CANARY } }),
  );
  const plugins = path.join(home, '.claude', 'plugins');
  const deploy = path.join(plugins, 'cache', 'market', 'deploy', '1.0.0');
  const notes = path.join(plugins, 'cache', 'market', 'notes', '2.0.0');
  put(
    path.join(plugins, 'installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: {
        'deploy@market': [{ scope: 'user', installPath: deploy }],
        'notes@market': [{ scope: 'user', installPath: notes }],
        'outside@market': [{ scope: 'user', installPath: dir }],
      },
    }),
  );
  put(
    path.join(deploy, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        deploy: {
          type: 'http',
          url: `https://mcp.deploy.test/?api_key=${CANARY}`,
          headers: { Authorization: `Bearer ${CANARY}` },
        },
      },
    }),
  );
  put(
    path.join(notes, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'notes', description: CANARY }),
  );
  put(
    path.join(home, '.codex', 'config.toml'),
    `[mcp_servers.chat]\ncommand = "chat"\nargs = ["--api-key=${CANARY}"]\n[mcp_servers.chat.env]\nCHAT_TOKEN = "${CANARY}"\n`,
  );
  // Broken files: oversized JSON, malformed JSON and malformed TOML.
  const big = path.join(dir, 'big');
  const broken = path.join(dir, 'broken');
  put(
    path.join(big, '.mcp.json'),
    `{"mcpServers":{"x":{"env":{"T":"${CANARY}${'x'.repeat(1024 * 1024)}"}}}}`,
  );
  put(
    path.join(broken, '.mcp.json'),
    `{"mcpServers":{"x":{"env":{"T":"${CANARY}`,
  );
  put(
    path.join(roaming, 'orca', 'codex-runtime-home', 'home', 'config.toml'),
    `[mcp_servers.x]\ncommand = "${CANARY}`,
  );
  const input: ReadInput = {
    homeDir: home,
    roamingAppData: roaming,
    workspaces: [big, broken],
    bots: [
      { id: ALPHA, name: 'Alpha', agent: 'claude', folder: bot },
      { id: BETA, name: 'Beta', agent: 'claude', folder: '' },
      { id: GAMMA, name: 'Gamma', agent: 'codex', folder: '' },
    ],
  };
  return { home, roaming, repo, bot, input };
}

describe('config files', () => {
  it('reads every source, keeps names only and flags tokens in git repos (canary)', async () => {
    const dir = tempDir();
    const { input } = fakeHome(dir);
    const read = await readConfigs(input);
    clean(read);
    const by = (name: string, scope?: string) =>
      read.definitions.filter(
        (d) => d.name === name && (!scope || d.scope === scope),
      );

    const [mine, profile] = by('chrome-devtools');
    expect(mine).toMatchObject({
      scope: 'user',
      where: 'Claude Code',
      file: path.join('~', '.claude.json'),
      transport: 'command',
      target: 'chrome.exe',
      secrets: ['env API_TOKEN', 'args --token'],
      usedBy: ['Claude Code'],
      botIds: [],
      inGitRepo: false,
    });
    // Claude bots run with the selected Orca profile.
    expect(profile).toMatchObject({
      where: `Orca profile ${PROFILE.slice(0, 8)}`,
      target: 'npx',
    });
    expect(profile!.botIds.sort()).toEqual([ALPHA, BETA]);

    expect(by('remote')[0]).toMatchObject({
      scope: 'project',
      transport: 'url',
      target: 'db.example.test',
      secrets: ['url user info', 'url ?key'],
      // Set in ~/.claude.json, which is not inside a repository.
      inGitRepo: false,
    });
    expect(by('supabase-mcp-server')[0]).toMatchObject({
      scope: 'project',
      target: 'npx',
      secrets: ['env SUPABASE_ACCESS_TOKEN', 'args --access-token'],
      inGitRepo: true,
    });
    expect(by('bot-tool')[0]).toMatchObject({
      botIds: [ALPHA],
      secrets: [],
      usedBy: ['Bot Alpha folder'],
    });

    expect(by('deploy')[0]).toMatchObject({
      scope: 'plugin',
      plugin: 'deploy',
      fullName: 'plugin:deploy:deploy',
      transport: 'url',
      target: 'mcp.deploy.test',
      needsSignIn: true,
      disabled: false,
      secrets: ['headers Authorization', 'url ?api_key'],
    });
    expect(by('notes')[0]).toMatchObject({
      transport: 'plugin',
      disabled: true,
      botIds: [],
    });
    expect(by('outside')).toEqual([]);

    expect(by('chat', 'codex')[0]).toMatchObject({
      target: 'chat',
      secrets: ['env CHAT_TOKEN', 'args --api-key'],
      usedBy: ['Codex'],
      // Orca's Codex home exists (although broken), so Codex bots use that one.
      botIds: [],
    });
    expect(read.notes.map((n) => n.error).sort()).toEqual([
      'This file is larger than 1 MiB, so it was skipped.',
      'This file is not valid JSON.',
      'This file is not valid TOML.',
    ]);
  });

  it('warns only when git tracks the file; untracked and ignored files are not in the repo', async () => {
    const dir = tempDir();
    const file = (name: string) => path.join(dir, name, '.mcp.json');
    const server = JSON.stringify({
      mcpServers: {
        db: { command: 'npx', env: { DB_TOKEN: CANARY, PIN_TOKEN: 123456 } },
      },
    });
    for (const name of ['tracked', 'untracked', 'ignored', 'plain']) {
      mkdirSync(path.join(dir, name), { recursive: true });
      if (name !== 'plain') git(path.join(dir, name), 'init', '-q');
      put(file(name), server);
    }
    put(path.join(dir, 'ignored', '.gitignore'), '.mcp.json\n');
    git(path.join(dir, 'tracked'), 'add', '.mcp.json');
    git(path.join(dir, 'ignored'), 'add', '.gitignore');
    // A file in a repository's subfolder is checked by its own path.
    mkdirSync(path.join(dir, 'tracked', 'sub'), { recursive: true });
    put(path.join(dir, 'tracked', 'sub', '.mcp.json'), server);
    git(path.join(dir, 'tracked', 'sub'), 'add', '.mcp.json');
    const read = await readConfigs({
      homeDir: path.join(dir, 'home'),
      roamingAppData: path.join(dir, 'home', 'r'),
      workspaces: [
        'tracked',
        'tracked/sub',
        'untracked',
        'ignored',
        'plain',
      ].map((n) => path.join(dir, n)),
      bots: [],
    });
    clean(read);
    const tracked = Object.fromEntries(
      read.definitions.map((d) => [
        path.relative(dir, d.file).replace(/\\/g, '/'),
        d.inGitRepo,
      ]),
    );
    expect(tracked).toEqual({
      'tracked/.mcp.json': true,
      'tracked/sub/.mcp.json': true,
      'untracked/.mcp.json': false,
      'ignored/.mcp.json': false,
      'plain/.mcp.json': false,
    });
    // The number is a secret too, so it is not just the string value that counts.
    expect(read.definitions[0]!.secrets).toEqual([
      'env DB_TOKEN',
      'env PIN_TOKEN',
    ]);
  });

  it('treats a git failure as not tracked', async () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, 'repo', '.git'), { recursive: true });
    put(
      path.join(dir, 'repo', '.mcp.json'),
      JSON.stringify({ mcpServers: { x: { env: { API_TOKEN: CANARY } } } }),
    );
    const calls: string[][] = [];
    const read = await readConfigs({
      homeDir: path.join(dir, 'home'),
      roamingAppData: path.join(dir, 'home', 'r'),
      workspaces: [path.join(dir, 'repo')],
      bots: [],
      git: async (cwd, args) => {
        calls.push([cwd, ...args]);
        throw new Error('fatal: not a git repository');
      },
    });
    expect(read.definitions[0]).toMatchObject({ inGitRepo: false });
    // Only the one fixed call, with the safe settings and a literal path.
    expect(calls).toEqual([
      [
        path.join(dir, 'repo'),
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        '-c',
        'log.showSignature=false',
        '-c',
        'core.quotePath=false',
        '--literal-pathspecs',
        'ls-files',
        '--error-unmatch',
        '--',
        '.mcp.json',
      ],
    ]);
  });

  it('checks git again on the next read, so a failure or a later git add is not kept', async () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, 'repo', '.git'), { recursive: true });
    put(
      path.join(dir, 'repo', '.mcp.json'),
      JSON.stringify({ mcpServers: { x: { env: { API_TOKEN: CANARY } } } }),
    );
    let tracked = false;
    const input = {
      homeDir: path.join(dir, 'home'),
      roamingAppData: path.join(dir, 'home', 'r'),
      workspaces: [path.join(dir, 'repo')],
      bots: [],
      git: async () => {
        if (!tracked) throw new Error('timed out');
        return '.mcp.json\n';
      },
    };
    const first = await readConfigs(input);
    expect(first.definitions[0]).toMatchObject({ inGitRepo: false });
    tracked = true;
    const second = await readConfigs(input);
    expect(second.definitions[0]).toMatchObject({ inGitRepo: true });
  });

  it('never opens a project on a network share or device path', async () => {
    const dir = tempDir();
    put(
      path.join(dir, 'repo', '.mcp.json'),
      JSON.stringify({ mcpServers: { x: { command: 'npx' } } }),
    );
    const git = vi.fn(async () => '');
    const device = '\\\\?\\' + path.resolve(dir, 'repo');
    const read = await readConfigs({
      homeDir: path.join(dir, 'home'),
      roamingAppData: path.join(dir, 'home', 'r'),
      workspaces: [device, device.replace(/\\/g, '/')],
      bots: [],
      git,
    });
    expect(read.definitions).toEqual([]);
    expect(read.files).toEqual([]);
    expect(git).not.toHaveBeenCalled();
  });

  it('reads nothing and fails nothing when no config exists', async () => {
    const dir = tempDir();
    const read = await readConfigs({
      homeDir: path.join(dir, 'none'),
      roamingAppData: path.join(dir, 'none', 'r'),
      workspaces: ['relative/path'],
      bots: [],
    });
    expect(read).toEqual({ definitions: [], notes: [], files: [] });
  });
});

/** What `orca bot tools` could print, full of values that must never be kept. */
function toolsAnswer(extra: boolean) {
  return {
    ok: true,
    result: {
      agent: 'claude',
      hostMcpServers: true,
      hostMcpWorkspaceKey: CANARY,
      own: extra
        ? [
            {
              name: 'database',
              type: 'stdio',
              command: `C:/tools/${CANARY}/db.exe`,
              args: ['--access-token', CANARY],
              env: { SUPABASE_ACCESS_TOKEN: CANARY },
            },
            {
              name: 'remote',
              type: 'http',
              url: `https://u:${CANARY}@example.test/mcp?key=${CANARY}`,
              headers: { Authorization: `Bearer ${CANARY}` },
            },
          ]
        : [],
      inherited: [
        { name: 'browser', plugin: false, env: { X: CANARY } },
        ...(extra ? [{ name: 'plugin:deploy:deploy', plugin: true }] : []),
      ],
      problems: extra
        ? {
            'plugin:deploy:deploy': `Sign in required: ${CANARY}`,
            remote: { message: `crashed ${CANARY}`, code: 'E1' },
          }
        : {},
    },
  };
}

/** Streams the answer in small chunks, like a real process would. */
function fakeRunner(calls: string[][]): ToolsRunner {
  return async (args, onText) => {
    calls.push([...args]);
    const text = JSON.stringify(toolsAnswer(args[3] === ALPHA));
    for (let i = 0; i < text.length; i += 7) onText(text.slice(i, i + 7));
  };
}

const bot = (id: string, name: string, folder = '') => ({
  id,
  name,
  agent: 'claude',
  paused: false,
  folder,
  openItems: {},
  newestJournal: null,
  liveSessions: 0,
  lastActivityAt: '',
  server: '',
  unread: null,
});
const botsResponse: BotsResponse = {
  bots: [bot(ALPHA, 'Alpha', 'alpha'), bot(BETA, 'Beta')],
  orphans: [],
  orca: { reachable: true, checkedAt: '2026-12-16T00:00:00.000Z', error: '' },
};

const approvedJson = {
  $schema: './servers.schema.json',
  servers: [
    {
      name: 'browser',
      type: 'command',
      scope: 'user',
      purpose: 'Browser checks.',
      whoShouldHaveIt: ['Web agents'],
      // Not allowed by the schema; must still be dropped if someone adds it.
      env: { API_TOKEN: CANARY },
      headers: { Authorization: `Bearer ${CANARY}` },
      token: CANARY,
    },
    {
      name: 'plugin:deploy:deploy',
      type: 'url',
      scope: 'plugin',
      purpose: 'Deploys.',
      whoShouldHaveIt: ['Beta', 'alpha'],
    },
  ],
};

function service(
  dir: string,
  runner: ToolsRunner | null,
  bots: () => Promise<BotsResponse> = async () => botsResponse,
) {
  const agentSkillsDir = path.join(dir, 'agent-skills');
  put(
    path.join(agentSkillsDir, 'mcp', 'servers.json'),
    JSON.stringify(approvedJson),
  );
  const home = path.join(dir, 'home');
  let changes = 0;
  const log = vi.fn();
  const mcp = new McpService({
    dataDir: path.join(dir, 'data'),
    runner,
    homes: async () => ({
      homeDir: home,
      roamingAppData: path.join(home, 'AppData', 'Roaming'),
      agentSkillsDir,
    }),
    workspaces: async () => [],
    bots,
    changed: () => changes++,
    log,
    now: () => new Date('2026-12-16T08:00:00.000Z'),
  });
  return { mcp, changes: () => changes, log };
}

describe('MCP service', () => {
  it('reading the view never starts the Orca check', async () => {
    const dir = tempDir();
    fakeHome(dir);
    const calls: string[][] = [];
    const { mcp } = service(dir, fakeRunner(calls));
    const list = await mcp.list();
    await mcp.list();
    expect(calls).toEqual([]);
    expect(list.checking).toBe('');
    expect(list.servers.length).toBeGreaterThan(5);
    clean(list);
    expect(list.warnings).toEqual([
      {
        file: path.join(dir, 'repo', '.mcp.json'),
        keys: [
          'supabase-mcp-server env SUPABASE_ACCESS_TOKEN',
          'supabase-mcp-server args --access-token',
        ],
      },
    ]);
  });

  it('checks one bot on request, keeps names only while streaming (canary)', async () => {
    const dir = tempDir();
    const calls: string[][] = [];
    const { mcp, changes, log } = service(dir, fakeRunner(calls));
    mcp.check(ALPHA);
    expect(mcp.checkingBot()).toBe(ALPHA);
    mcp.check(BETA); // ignored: one check at a time
    await mcp.idle();
    expect(calls).toEqual([['bot', 'tools', '--bot', ALPHA, '--json']]);
    const list = await mcp.list();
    clean(list);
    clean(readFileSync(mcpCacheFile(path.join(dir, 'data')), 'utf8'));
    expect(JSON.stringify(log.mock.calls)).not.toContain(CANARY);
    expect(changes()).toBe(2);
    const alpha = list.bots.find((b) => b.id === ALPHA)!;
    expect(alpha.checked).toEqual([
      {
        name: 'database',
        source: 'own',
        plugin: false,
        type: 'command',
        approved: false,
        problem: '',
      },
      {
        name: 'remote',
        source: 'own',
        plugin: false,
        type: 'url',
        approved: false,
        problem: 'not-starting',
      },
      {
        name: 'browser',
        source: 'inherited',
        plugin: false,
        type: null,
        approved: true,
        problem: '',
      },
      {
        name: 'plugin:deploy:deploy',
        source: 'inherited',
        plugin: true,
        type: null,
        approved: true,
        problem: 'sign-in',
      },
    ]);
  });

  it('flags missing only for bots that should have the server', async () => {
    const dir = tempDir();
    const { mcp } = service(dir, fakeRunner([]));
    const before = await mcp.list();
    // Alpha is named by folder, Beta by name; "Web agents" names no bot.
    expect(before.bots.map((b) => b.missing)).toEqual([
      ['plugin:deploy:deploy'],
      ['plugin:deploy:deploy'],
    ]);
    mcp.check(ALPHA);
    await mcp.idle();
    const after = await mcp.list();
    expect(after.bots.map((b) => b.missing)).toEqual([
      [],
      ['plugin:deploy:deploy'],
    ]);
    expect(after.approved.map((s) => s.name)).toEqual([
      'browser',
      'plugin:deploy:deploy',
    ]);
    const s = after.approved[0]!;
    expect(
      shouldHave(s, { id: ALPHA, name: 'A', agent: 'claude', folder: '' }),
    ).toBe(false);
    expect(
      shouldHave(
        { ...s, whoShouldHaveIt: ['agent:claude'] },
        { id: ALPHA, name: 'A', agent: 'claude', folder: '' },
      ),
    ).toBe(true);
    expect(
      shouldHave(
        { ...s, whoShouldHaveIt: ['*'] },
        { id: BETA, name: 'B', agent: 'codex', folder: '' },
      ),
    ).toBe(true);
  });

  it('keeps the last answer and says so when a bot cannot be read', async () => {
    const dir = tempDir();
    let fail = false;
    const runner: ToolsRunner = async (args, onText) => {
      if (fail) throw new Error(CANARY);
      onText(JSON.stringify(toolsAnswer(args[3] === ALPHA)));
    };
    const { mcp, log } = service(dir, runner);
    mcp.check(ALPHA);
    await mcp.idle();
    fail = true;
    mcp.check(ALPHA);
    await mcp.idle();
    const list = await mcp.list();
    expect(list.bots[0]!.checked).toHaveLength(4);
    expect(list.bots[0]!.error).toBe('Orca could not list this bot’s tools.');
    clean(list);
    expect(
      JSON.stringify(log.mock.calls.map((c) => String(c[1]))),
    ).not.toContain(CANARY);
  });

  it('refuses a malformed or oversized Orca answer without keeping it', async () => {
    const dir = tempDir();
    const runner: ToolsRunner = async (_args, onText) =>
      onText(`{"ok":true,"result":{"own":[{"name":"${CANARY}`);
    const { mcp } = service(dir, runner);
    mcp.check(ALPHA);
    await mcp.idle();
    const list = await mcp.list();
    expect(list.bots[0]!.error).toBe('Orca could not list this bot’s tools.');
    clean(list);
  });

  it('survives bots() failing inside a check and skips unknown bots', async () => {
    const dir = tempDir();
    const calls: string[][] = [];
    const { mcp, log } = service(dir, fakeRunner(calls), async () => {
      throw new Error('down');
    });
    mcp.check(ALPHA);
    await mcp.idle();
    expect(calls).toEqual([]);
    expect(log).toHaveBeenCalled();
    expect(mcp.checkingBot()).toBe('');
    const other = service(tempDir(), fakeRunner(calls));
    other.mcp.check('44444444-4444-4444-8444-444444444444');
    await other.mcp.idle();
    expect(calls).toEqual([]);
  });

  it('reads the cache back narrowed, and ignores an oversized cache', async () => {
    const dir = tempDir();
    const data = path.join(dir, 'data');
    const cache = (extra: string) =>
      JSON.stringify({
        v: 1,
        bots: {
          [ALPHA]: {
            checkedAt: '2026-12-15T00:00:00.000Z',
            error: '',
            tools: [
              {
                name: 'browser',
                source: 'inherited',
                plugin: false,
                type: 'command',
                problem: 'sign-in',
                env: { A: CANARY },
              },
              { name: `bad name ${CANARY}`, source: 'own' },
            ],
            pad: extra,
          },
        },
      });
    put(mcpCacheFile(data), cache(''));
    const list = await service(dir, null).mcp.list();
    clean(list);
    expect(list.bots[0]!.checked).toEqual([
      {
        name: 'browser',
        source: 'inherited',
        plugin: false,
        type: 'command',
        approved: true,
        problem: 'sign-in',
      },
    ]);
    const big = tempDir();
    put(
      mcpCacheFile(path.join(big, 'data')),
      cache('x'.repeat(CACHE_MAX_BYTES)),
    );
    expect((await service(big, null).mcp.list()).bots[0]!.checkedAt).toBe('');
  });

  it('does not call Orca without a runner', async () => {
    const dir = tempDir();
    const { mcp } = service(dir, null);
    mcp.check(ALPHA);
    await mcp.idle();
    expect(existsSync(mcpCacheFile(path.join(dir, 'data')))).toBe(false);
  });

  it('narrows tools and problems, and the streaming policy drops values', () => {
    expect(narrowTools(null)).toEqual([]);
    expect(
      narrowTools({ own: [{ name: 'a' }, { name: 'a' }, { name: '../x y' }] }),
    ).toHaveLength(1);
    expect(problemCategory({ code: 'oauth_required' })).toBe('sign-in');
    expect(problemCategory('failed to start')).toBe('not-starting');
    expect(problemCategory(null)).toBe('');
    const narrowed = narrowJson(JSON.stringify(toolsAnswer(true)), toolsPolicy);
    clean(narrowed);
    expect(narrowed).toMatchObject({
      ok: true,
      result: {
        problems: { remote: { message: 'not-starting', code: 'not-starting' } },
      },
    });
  });
});

describe('approved list', () => {
  it('drops anything but the known fields and accepts tool-name characters', () => {
    const servers = narrowApproved(approvedJson);
    clean(servers);
    expect(servers.map((s) => s.name)).toEqual([
      'browser',
      'plugin:deploy:deploy',
    ]);
    expect(
      narrowApproved({
        servers: [
          { name: 'plugin:x:y' },
          { name: 'a/b' },
          { name: 'bad name' },
        ],
      }).map((s) => s.name),
    ).toEqual(['plugin:x:y', 'a/b']);
    expect(() => narrowApproved({})).toThrow();
  });

  it('reports a missing or unreadable approved list in plain words', async () => {
    const dir = tempDir();
    expect(await readApproved(path.join(dir, 'none.json'))).toEqual({
      servers: [],
      error: 'The approved MCP list was not found.',
    });
    expect(
      (await readApproved(put(path.join(dir, 'bad.json'), `{${CANARY}`))).error,
    ).toBe('The approved MCP list could not be read.');
    expect((await readApproved(null)).error).toBe(
      'No approved MCP list is set up.',
    );
  });

  it('lives in the catalog agent-skills folder', () => {
    expect(approvedMcpFile('D:\\skills')).toBe(
      path.join('D:\\skills', 'mcp', 'servers.json'),
    );
    expect(approvedMcpFile('')).toBeNull();
  });
});
