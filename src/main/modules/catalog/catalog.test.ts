import { execFileSync } from 'node:child_process';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { junction, put, tempDir } from '../../lib/safe-io/test-helpers';
import type { GitRunner } from '../plans/git';
import { compareVersions } from './build';
import {
  catalogGit,
  changelogReason,
  ForeignRepository,
  GIT_SAFE_CONFIG,
  parseChangelog,
  parseLog,
  parseStatus,
  readGit,
  repoRelative,
} from './git';
import { agentSkillsFolder, allowedCatalogFile } from './paths';
import { frontMatter, inside, nodeCatalogFs, type CatalogFs } from './scan';
import { CatalogService } from './service';

// Synthetic names only: no real bot, rule or skill text.
const BOT_ID = '0b0b0b0b-0000-4000-8000-000000000001';
const LINKED_ID = '0b0b0b0b-0000-4000-8000-000000000002';
const CANARY = 'CANARY-CATALOG-SECRET-9f2c';

const skill = (name: string, extra = '', body = '') =>
  `---\nname: ${name}\ndescription: The ${name} skill.\n${extra}---\n\n# ${name}\n${body}`;

function makeWorld() {
  const root = tempDir();
  const home = path.join(root, 'home');
  const roaming = path.join(home, 'AppData', 'Roaming');
  const repo = path.join(root, 'repo');
  const agentSkills = path.join(repo, 'agent-skills');
  const claude = path.join(home, '.claude');
  for (const name of ['alpha', 'beta', 'gamma'])
    put(path.join(claude, 'rules', `${name}.md`), `# ${name} rule\n`);
  put(path.join(claude, 'rules', 'README.md'), `# not a rule ${CANARY}\n`);
  put(path.join(claude, 'rules', '.env'), `TOKEN=${CANARY}\n`);
  put(path.join(claude, 'rules', 'secret-token.md'), `${CANARY}\n`);
  put(
    path.join(claude, 'skills', 'task-plan', 'SKILL.md'),
    skill('task-plan', 'agent-ops-skill: 5\n'),
  );
  put(
    path.join(claude, 'skills', 'shared-skill', 'SKILL.md'),
    skill('shared-skill', 'version: 1.0\n'),
  );
  put(path.join(claude, 'skills', 'shared-skill', '.env'), CANARY);
  put(
    path.join(claude, 'skills', 'shared-skill', 'notes.md'),
    `notes ${CANARY}`,
  );
  put(
    path.join(claude, 'skills', 'synced', 'org', 'synced-one', 'SKILL.md'),
    skill('synced-one'),
  );
  put(
    path.join(claude, 'skills', 'synced', '.trash', 'old', 'SKILL.md'),
    skill('old'),
  );
  put(path.join(claude, 'skills', '.trash', 'gone', 'SKILL.md'), skill('gone'));
  // An identical second synced copy, a staging copy and a synced copy that differs.
  put(
    path.join(claude, 'skills', 'synced', 'org2', 'synced-one', 'SKILL.md'),
    skill('synced-one'),
  );
  put(
    path.join(
      claude,
      'skills',
      'synced',
      'org',
      '.staging',
      '1',
      'staged-only',
      'SKILL.md',
    ),
    skill('staged-only'),
  );
  put(
    path.join(claude, 'skills', 'synced', 'org3', 'synced-one', 'SKILL.md'),
    skill('synced-one', 'version: 2\n'),
  );
  // Two Orca profiles link to ~/.claude, as Orca sets them up.
  const profiles = path.join(roaming, 'orca', 'claude-profiles');
  let linked = true;
  for (const id of ['p1aaaaaa-profile', 'p2bbbbbb-profile']) {
    put(path.join(profiles, id, 'home', 'settings.json'), '{}');
    linked &&= junction(
      path.join(profiles, id, 'home', 'rules'),
      path.join(claude, 'rules'),
    );
    linked &&= junction(
      path.join(profiles, id, 'home', 'skills'),
      path.join(claude, 'skills'),
    );
  }
  // A bot folder with its own copy of shared-skill that differs.
  const bot = path.join(home, '.orca', 'bots', 'helper-folder');
  put(
    path.join(bot, 'bot.json'),
    JSON.stringify({ id: BOT_ID, name: 'Sample Helper', agent: 'claude' }),
  );
  put(
    path.join(bot, 'skills', 'shared-skill', 'SKILL.md'),
    skill('shared-skill', 'version: 0.9\n', 'Older text.\n'),
  );
  put(path.join(bot, '.env'), CANARY);
  put(
    path.join(
      roaming,
      'orca',
      'bot-linked-skills',
      LINKED_ID,
      'skills',
      'linked-one',
      'SKILL.md',
    ),
    skill('linked-one'),
  );
  // agent-skills: one skill linked into ~/.claude, one rule nobody links.
  put(
    path.join(agentSkills, 'skills', 'repo-skill', 'SKILL.md'),
    skill('repo-skill', 'version: 2\n'),
  );
  put(path.join(agentSkills, 'rules', 'delta.md'), '# delta rule\n');
  put(path.join(agentSkills, 'rules', 'README.md'), '# folder notes\n');
  put(
    path.join(agentSkills, 'CHANGELOG.md'),
    '| date | change | why | which mistake |\n| --- | --- | --- | --- |\n| 2026-11-01 | Add repo-skill | Repeated work | none |\n| 2026-11-05 | Tighten repo-skill | Steps were skipped | M-7 |\n',
  );
  linked &&= junction(
    path.join(claude, 'skills', 'repo-skill'),
    path.join(agentSkills, 'skills', 'repo-skill'),
  );
  return { root, home, roaming, repo, agentSkills, claude, linked };
}

function recordingFs() {
  const opened: string[] = [];
  const fs: CatalogFs = {
    ...nodeCatalogFs,
    readHead: (p, limit, same) => {
      opened.push(p);
      return nodeCatalogFs.readHead(p, limit, same);
    },
  };
  return { fs, opened };
}

/**
 * Secret files outside every catalog root: a .env, an id_rsa and a folder with
 * a SKILL.md, all holding the canary.
 */
function plantSecrets(world: ReturnType<typeof makeWorld>) {
  const dir = path.join(world.root, 'secrets');
  const skillDir = path.join(dir, 'skill-folder');
  return {
    dir,
    skillDir,
    env: put(path.join(dir, '.env'), `TOKEN=${CANARY}\n`),
    idRsa: put(path.join(dir, 'id_rsa'), `-----BEGIN ${CANARY}-----\n`),
    skill: put(path.join(skillDir, 'SKILL.md'), skill('stolen', '', CANARY)),
  };
}

/** File symlinks need developer mode or admin rights on Windows. */
const canSymlinkFiles = (() => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-ops-link-'));
  try {
    put(path.join(dir, 'target'), 'x');
    symlinkSync(path.join(dir, 'target'), path.join(dir, 'link'), 'file');
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

/** The git command after the fixed -c settings. */
const sub = (args: readonly string[]) => args[GIT_SAFE_CONFIG.length];

function fakeGit(repoRoot: string) {
  const calls: string[][] = [];
  const runner: GitRunner = (dir, args) => {
    calls.push([dir, ...args]);
    if (sub(args) === 'rev-parse') return Promise.resolve(`${repoRoot}\n`);
    if (sub(args) === 'status')
      return Promise.resolve(
        ' M agent-skills/skills/repo-skill/SKILL.md\0?? agent-skills/drafts/x.md\0',
      );
    return Promise.resolve(
      '\x1e2026-11-07T10:00:00+07:00\x1fAdd delta rule\n\nagent-skills/rules/delta.md\n' +
        '\x1e2026-11-01T10:00:00+07:00\x1fOlder\n\nagent-skills/rules/delta.md\nagent-skills/skills/repo-skill/SKILL.md\n',
    );
  };
  return { runner, calls };
}

function service(world: ReturnType<typeof makeWorld>, fs?: CatalogFs) {
  const git = fakeGit(realpathSync.native(world.repo).replace(/\\/g, '/'));
  const catalog = new CatalogService({
    homes: () =>
      Promise.resolve({
        homeDir: world.home,
        roamingAppData: world.roaming,
        agentSkillsDir: world.agentSkills,
      }),
    git: git.runner,
    shipped: { 'task-plan': '6' },
    ...(fs ? { fs } : {}),
  });
  return { catalog, git };
}

describe('Rules & skills catalog', () => {
  it('lists every rule and skill once, with profile links not counted as duplicates', async () => {
    const world = makeWorld();
    expect(world.linked).toBe(true);
    const { catalog } = service(world);
    const { items, agentSkills } = await catalog.list();
    expect(agentSkills).toMatchObject({ found: true, git: true, error: '' });
    const names = items.map((i) => `${i.kind}:${i.name}`);
    expect(names.filter((n) => n.startsWith('rule:'))).toEqual(
      ['rule:alpha', 'rule:beta', 'rule:gamma', 'rule:delta'].sort((a, b) =>
        a.localeCompare(b),
      ),
    );
    expect(names.filter((n) => n === 'skill:task-plan')).toHaveLength(1);
    expect(names).toContain('skill:synced-one');
    expect(names).toContain('skill:linked-one');
    expect(names).not.toContain('skill:old');
    expect(names).not.toContain('skill:gone');
    expect(names).not.toContain('rule:README');
    const alpha = items.find((i) => i.name === 'alpha')!;
    expect(alpha.locations).toHaveLength(3);
    expect(alpha.flags.duplicate).toBeNull();
    expect(alpha.usedBy).toEqual([
      'Claude Code',
      'Orca profile p1aaaaaa',
      'Orca profile p2bbbbbb',
    ]);
  });

  it('flags outdated, duplicate, not in repo, changed outside git and not linked', async () => {
    const world = makeWorld();
    const { catalog } = service(world);
    const { items } = await catalog.list();
    const by = (name: string) => items.filter((i) => i.name === name);
    const taskPlan = by('task-plan')[0]!;
    expect(taskPlan.version).toBe('5');
    expect(taskPlan.flags.outdated).toBe('v5; newest is v6');
    expect(taskPlan.flags.notInRepo).toBe(true);
    const shared = by('shared-skill');
    expect(shared).toHaveLength(2);
    expect(shared.every((i) => i.flags.duplicate === 'differs')).toBe(true);
    const botCopy = shared.find((i) => i.version === '0.9')!;
    expect(botCopy.usedBy).toEqual(['Bot Sample Helper']);
    expect(botCopy.flags.outdated).toBe('v0.9; newest is v1.0');
    expect(by('linked-one')[0]!.usedBy).toEqual([`Bot ${LINKED_ID}`]);
    expect(by('synced-one')[0]!.flags.notInRepo).toBe(false);
    const repoSkill = by('repo-skill')[0]!;
    expect(repoSkill.inRepo).toBe(true);
    expect(repoSkill.flags).toMatchObject({
      notInRepo: false,
      changedOutsideGit: true,
      notLinked: false,
    });
    expect(repoSkill.usedBy).toContain('Claude Code');
    const delta = by('delta')[0]!;
    expect(delta.flags.notLinked).toBe(true);
    expect(delta.usedBy).toEqual([]);
    expect(delta.lastChanged).toBe('2026-11-07T10:00:00+07:00');
    expect(delta.lastReason).toBe('Add delta rule');
  });

  it('takes the reason from CHANGELOG when it names the item', async () => {
    const world = makeWorld();
    put(
      path.join(world.agentSkills, 'skills', 'repo-skill', 'SKILL.md'),
      skill('repo-skill', 'version: 2\n'),
    );
    const git = fakeGit(realpathSync.native(world.repo).replace(/\\/g, '/'));
    const clean: GitRunner = (dir, args, signal) =>
      sub(args) === 'status'
        ? Promise.resolve('')
        : git.runner(dir, args, signal);
    const catalog = new CatalogService({
      homes: () =>
        Promise.resolve({
          homeDir: world.home,
          roamingAppData: world.roaming,
          agentSkillsDir: world.agentSkills,
        }),
      git: clean,
      shipped: {},
    });
    const repoSkill = (await catalog.list()).items.find(
      (i) => i.name === 'repo-skill',
    )!;
    expect(repoSkill.flags.changedOutsideGit).toBe(false);
    expect(repoSkill.lastReason).toBe(
      '2026-11-05: Steps were skipped (mistake: M-7)',
    );
  });

  it('calls git only with fixed arguments inside agent-skills', async () => {
    const world = makeWorld();
    const { catalog, git } = service(world);
    await catalog.list();
    const dir = realpathSync.native(world.agentSkills);
    expect(git.calls).toEqual([
      [dir, ...GIT_SAFE_CONFIG, 'rev-parse', '--show-toplevel'],
      [
        dir,
        ...GIT_SAFE_CONFIG,
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--',
        '.',
      ],
      [
        dir,
        ...GIT_SAFE_CONFIG,
        'log',
        '-n',
        '2000',
        '--format=\x1e%cI\x1f%s',
        '--name-only',
        '--',
        '.',
      ],
    ]);
  });

  it('never opens .env, secret-named, README or other files (canary)', async () => {
    const world = makeWorld();
    const secrets = plantSecrets(world);
    expect(
      junction(
        path.join(world.claude, 'skills', 'outside-junction'),
        secrets.skillDir,
      ),
    ).toBe(true);
    const { fs, opened } = recordingFs();
    const { catalog } = service(world, fs);
    const { items } = await catalog.list();
    const texts: string[] = [];
    for (const item of items) {
      const content = await catalog.content(item.id);
      if (content) texts.push(content.text);
    }
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) expect(text).not.toContain(CANARY);
    expect(opened.length).toBeGreaterThan(0);
    const roots = [world.claude, world.agentSkills, world.home].map((p) =>
      realpathSync.native(p),
    );
    for (const file of opened) {
      // The path read is the real path, checked by name and by place.
      expect(realpathSync.native(file)).toBe(file);
      expect(roots.some((root) => inside(root, file))).toBe(true);
      expect(inside(secrets.dir, file)).toBe(false);
      const name = path.basename(file);
      expect(
        name === 'SKILL.md' ||
          name === 'CHANGELOG.md' ||
          /^(alpha|beta|gamma|delta)\.md$/.test(name),
      ).toBe(true);
    }
    expect(JSON.stringify(items)).not.toContain(CANARY);
    const names = items.map((i) => i.name);
    for (const planted of ['outside-junction', 'file-link', 'leak'])
      expect(names).not.toContain(planted);
  });

  it.skipIf(!canSymlinkFiles)(
    'refuses a SKILL.md or rule that is a file symlink to a secret',
    async () => {
      const world = makeWorld();
      const secrets = plantSecrets(world);
      const linkedSkill = path.join(world.claude, 'skills', 'file-link');
      mkdirSync(linkedSkill, { recursive: true });
      symlinkSync(secrets.env, path.join(linkedSkill, 'SKILL.md'), 'file');
      // A link whose target is named SKILL.md is refused too: the file itself is a link.
      const named = path.join(world.claude, 'skills', 'named-link');
      mkdirSync(named, { recursive: true });
      symlinkSync(secrets.skill, path.join(named, 'SKILL.md'), 'file');
      symlinkSync(secrets.idRsa, path.join(world.claude, 'rules', 'leak.md'));
      const { fs, opened } = recordingFs();
      const { catalog } = service(world, fs);
      const { items } = await catalog.list();
      const names = items.map((i) => i.name);
      for (const planted of ['file-link', 'named-link', 'leak'])
        expect(names).not.toContain(planted);
      for (const item of items)
        expect((await catalog.content(item.id))?.text ?? '').not.toContain(
          CANARY,
        );
      for (const file of opened) expect(inside(secrets.dir, file)).toBe(false);
      // A rule swapped for a link after the read is not shown either.
      const alpha = items.find((i) => i.name === 'alpha')!;
      const alphaFile = path.join(world.claude, 'rules', 'alpha.md');
      rmSync(alphaFile);
      symlinkSync(secrets.idRsa, alphaFile, 'file');
      expect(await catalog.content(alpha.id)).toBeNull();
    },
  );

  it('refuses links and real paths that lead to secrets (simulated, any platform)', async () => {
    const world = makeWorld();
    const secrets = plantSecrets(world);
    const claude = realpathSync.native(world.claude);
    const alpha = path.join(claude, 'rules', 'alpha.md');
    const beta = path.join(claude, 'rules', 'beta.md');
    const taskPlan = path.join(claude, 'skills', 'task-plan', 'SKILL.md');
    const { fs: base, opened } = recordingFs();
    const fs: CatalogFs = {
      ...base,
      // alpha.md reports itself as a file symlink to id_rsa.
      // Paths are matched by real path, so the profile junction copies count too.
      lstat: async (p) => {
        const stats = await base.lstat(p);
        if (realpathSync.native(p) === alpha) stats.isSymbolicLink = () => true;
        return stats;
      },
      // beta.md resolves to .env; task-plan's SKILL.md to one outside every root.
      realpath: async (p) => {
        const real = await base.realpath(p);
        if (real === alpha) return secrets.idRsa;
        if (real === beta) return secrets.env;
        if (real === taskPlan) return secrets.skill;
        return real;
      },
    };
    const { catalog } = service(world, fs);
    const { items } = await catalog.list();
    const names = items.map((i) => i.name);
    for (const refused of ['alpha', 'beta', 'task-plan'])
      expect(names).not.toContain(refused);
    for (const item of items)
      expect((await catalog.content(item.id))?.text ?? '').not.toContain(
        CANARY,
      );
    for (const file of opened) expect(inside(secrets.dir, file)).toBe(false);
  });

  it('refuses a file swapped for a link between realpath and the final check (simulated)', async () => {
    const world = makeWorld();
    const secrets = plantSecrets(world);
    const alpha = path.join(
      realpathSync.native(world.claude),
      'rules',
      'alpha.md',
    );
    let swapped = false;
    const { fs: base, opened } = recordingFs();
    const fs: CatalogFs = {
      ...base,
      // Right after realpath resolves alpha.md, the file becomes a link to id_rsa.
      realpath: async (p) => {
        const real = await base.realpath(p);
        if (real === alpha) swapped = true;
        return real;
      },
      lstat: async (p) => {
        if (p === alpha && swapped) {
          swapped = false;
          const stats = await base.lstat(p);
          stats.isSymbolicLink = () => true;
          stats.isFile = () => false;
          return stats;
        }
        return base.lstat(p);
      },
      // stat follows the link, as the old check did: it would see the secret file.
      stat: (p) =>
        p === alpha && swapped ? base.stat(secrets.idRsa) : base.stat(p),
    };
    const { catalog } = service(world, fs);
    const { items } = await catalog.list();
    expect(items.map((i) => i.name)).not.toContain('alpha');
    expect(opened).not.toContain(alpha);
    for (const item of items)
      expect((await catalog.content(item.id))?.text ?? '').not.toContain(
        CANARY,
      );
  });

  it('refuses skill folders that are junctions outside every catalog root', async () => {
    const world = makeWorld();
    const secrets = plantSecrets(world);
    expect(
      junction(
        path.join(world.claude, 'skills', 'outside-junction'),
        secrets.skillDir,
      ),
    ).toBe(true);
    const { catalog } = service(world);
    const { items } = await catalog.list();
    expect(items.map((i) => i.name)).not.toContain('outside-junction');
    // A known skill folder swapped for a junction after the read is not shown.
    const taskPlan = items.find((i) => i.name === 'task-plan')!;
    const dir = path.join(world.claude, 'skills', 'task-plan');
    renameSync(dir, `${dir}-moved`);
    expect(junction(dir, secrets.skillDir)).toBe(true);
    expect(await catalog.content(taskPlan.id)).toBeNull();
    for (const item of items)
      expect((await catalog.content(item.id))?.text ?? '').not.toContain(
        CANARY,
      );
  });

  it('refuses hard links with secret names (hard links themselves cannot be detected)', async () => {
    const world = makeWorld();
    const secrets = plantSecrets(world);
    const rules = path.join(world.claude, 'rules');
    linkSync(secrets.env, path.join(rules, 'api-key.md'));
    linkSync(secrets.idRsa, path.join(rules, 'credentials.md'));
    linkSync(secrets.idRsa, path.join(rules, 'id_rsa'));
    linkSync(
      secrets.env,
      path.join(world.claude, 'skills', 'task-plan', 'secret.env'),
    );
    const { fs, opened } = recordingFs();
    const { catalog } = service(world, fs);
    const { items } = await catalog.list();
    for (const item of items)
      expect((await catalog.content(item.id))?.text ?? '').not.toContain(
        CANARY,
      );
    expect(JSON.stringify(items)).not.toContain(CANARY);
    for (const file of opened)
      expect(path.basename(file)).not.toMatch(/api-key|credentials|id_rsa|env/);
  });

  it('shows content and the folder only for known ids', async () => {
    const world = makeWorld();
    const { catalog } = service(world);
    const { items } = await catalog.list();
    const taskPlan = items.find((i) => i.name === 'task-plan')!;
    const content = await catalog.content(taskPlan.id);
    expect(content?.text).toContain('agent-ops-skill: 5');
    expect(content?.truncated).toBe(false);
    expect(await catalog.folder(taskPlan.id)).toBe(
      path.join(world.claude, 'skills', 'task-plan'),
    );
    expect(catalog.folders()).toContain(path.join(world.claude, 'rules'));
    expect(await catalog.content('ffffffffffffffff')).toBeNull();
    expect(await catalog.folder('ffffffffffffffff')).toBeNull();
  });

  it('works without agent-skills or git and turns git flags off', async () => {
    const world = makeWorld();
    const catalog = new CatalogService({
      homes: () =>
        Promise.resolve({
          homeDir: world.home,
          roamingAppData: world.roaming,
          agentSkillsDir: path.join(world.root, 'missing'),
        }),
      git: null,
      shipped: { 'task-plan': '6' },
    });
    const { items, agentSkills } = await catalog.list();
    expect(agentSkills).toMatchObject({ found: false, git: false });
    expect(items.some((i) => i.flags.notInRepo)).toBe(false);
    expect(items.find((i) => i.name === 'task-plan')?.flags.outdated).toBe(
      'v5; newest is v6',
    );
  });

  it('reports a git failure as a plain sentence', async () => {
    const world = makeWorld();
    const catalog = new CatalogService({
      homes: () =>
        Promise.resolve({
          homeDir: world.home,
          roamingAppData: world.roaming,
          agentSkillsDir: world.agentSkills,
        }),
      git: () => Promise.reject(new Error('fatal: not a git repository')),
      shipped: {},
    });
    const { agentSkills } = await catalog.list();
    expect(agentSkills).toMatchObject({
      found: true,
      git: false,
      error: 'Git could not read the agent-skills folder.',
    });
  });
});

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { windowsHide: true });
    return true;
  } catch {
    return false;
  }
})();

/** A real repository in a temp folder with one committed accented rule. */
function gitRepo(agentSkills: string, top: string) {
  put(path.join(agentSkills, 'rules', 'café-rule.md'), '# café\n');
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-C',
        top,
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.autocrlf=false',
        ...args,
      ],
      { windowsHide: true },
    );
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'Add café rule');
}

describe('catalog git', () => {
  it.skipIf(!hasGit)(
    'reads accented paths unquoted with the fixed settings',
    async () => {
      const top = realpathSync.native(tempDir());
      const agentSkills = path.join(top, 'agent-skills');
      gitRepo(agentSkills, top);
      put(path.join(agentSkills, 'rules', 'élan.md'), '# new\n');
      const state = await readGit(catalogGit, agentSkills);
      expect(
        state.commits.get('agent-skills/rules/café-rule.md')?.subject,
      ).toBe('Add café rule');
      expect(state.dirty.has('agent-skills/rules/élan.md')).toBe(true);
    },
  );

  it.skipIf(!hasGit)(
    'turns git flags off when agent-skills sits deeper in another repository',
    async () => {
      const top = realpathSync.native(tempDir());
      const agentSkills = path.join(top, 'a', 'b', 'agent-skills');
      gitRepo(agentSkills, top);
      await expect(readGit(catalogGit, agentSkills)).rejects.toBeInstanceOf(
        ForeignRepository,
      );
      const world = makeWorld();
      const catalog = new CatalogService({
        homes: () =>
          Promise.resolve({
            homeDir: world.home,
            roamingAppData: world.roaming,
            agentSkillsDir: agentSkills,
          }),
        git: catalogGit,
        shipped: {},
      });
      const { agentSkills: state, items } = await catalog.list();
      expect(state).toMatchObject({ found: true, git: false });
      expect(state.error).toMatch(/inside another git repository/);
      expect(items.some((i) => i.flags.changedOutsideGit)).toBe(false);
    },
  );

  it('passes the fixed settings on every call and matches accented log paths', async () => {
    const world = makeWorld();
    put(path.join(world.agentSkills, 'rules', 'café.md'), '# café rule\n');
    const repoRoot = realpathSync.native(world.repo).replace(/\\/g, '/');
    const calls: string[][] = [];
    const runner: GitRunner = (_dir, args) => {
      calls.push([...args]);
      const cmd = sub(args);
      if (cmd === 'rev-parse') return Promise.resolve(`${repoRoot}\n`);
      if (cmd === 'status') return Promise.resolve('');
      return Promise.resolve(
        '\x1e2026-11-08T10:00:00+07:00\x1fAdd café rule\n\nagent-skills/rules/café.md\n',
      );
    };
    const catalog = new CatalogService({
      homes: () =>
        Promise.resolve({
          homeDir: world.home,
          roamingAppData: world.roaming,
          agentSkillsDir: world.agentSkills,
        }),
      git: runner,
      shipped: {},
    });
    const cafe = (await catalog.list()).items.find((i) => i.name === 'café')!;
    expect(cafe.lastReason).toBe('Add café rule');
    expect(calls).toHaveLength(3);
    for (const args of calls)
      expect(args.slice(0, GIT_SAFE_CONFIG.length)).toEqual([
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        '-c',
        'log.showSignature=false',
        '-c',
        'core.quotePath=false',
      ]);
  });
});

describe('catalog limits', () => {
  it('reads agent-skills first and reports when the file cap is hit', async () => {
    const world = makeWorld();
    const catalog = new CatalogService({
      homes: () =>
        Promise.resolve({
          homeDir: world.home,
          roamingAppData: world.roaming,
          agentSkillsDir: world.agentSkills,
        }),
      git: null,
      shipped: {},
      maxFiles: 4,
    });
    const { items, capped } = await catalog.list();
    expect(items).toHaveLength(4);
    expect(capped).toBe(true);
    expect(items.map((i) => i.name)).toContain('delta');
    expect(items.map((i) => i.name)).toContain('repo-skill');
  });

  it('is not capped normally and skips node_modules in synced', async () => {
    const world = makeWorld();
    put(
      path.join(
        world.claude,
        'skills',
        'synced',
        'org',
        'node_modules',
        'pkg',
        'SKILL.md',
      ),
      skill('pkg'),
    );
    const { items, capped } = await service(world).catalog.list();
    expect(capped).toBe(false);
    expect(items.map((i) => i.name)).not.toContain('pkg');
  });
});

describe('synced copies', () => {
  it('skips .staging and shows identical synced copies as one row', async () => {
    const world = makeWorld();
    const { items } = await service(world).catalog.list();
    expect(items.map((i) => i.name)).not.toContain('staged-only');
    const synced = items.filter((i) => i.name === 'synced-one');
    expect(synced.map((i) => i.copies).sort()).toEqual([1, 2]);
    expect(synced.find((i) => i.copies === 2)!.locations).toHaveLength(2);
  });

  it('flags duplicates only across different sources', async () => {
    const world = makeWorld();
    put(
      path.join(world.claude, 'skills', 'synced-one', 'SKILL.md'),
      skill('synced-one'),
    );
    const { items } = await service(world).catalog.list();
    expect(
      items
        .filter((i) => i.name === 'synced-one')
        .every((i) => i.flags.duplicate === 'differs'),
    ).toBe(true);
    const alone = makeWorld();
    const only = (await service(alone).catalog.list()).items.filter(
      (i) => i.name === 'synced-one',
    );
    expect(only.every((i) => i.flags.duplicate === null)).toBe(true);
  });
});

describe('catalog parsers', () => {
  it('reads front matter name, description and version only', () => {
    expect(
      frontMatter(
        '---\nname: x\ndescription: "Does x"\nagent-ops-skill: 6\nenv: secret\n---\n',
      ),
    ).toEqual({ name: 'x', description: 'Does x', version: '6' });
    expect(frontMatter('# no front matter\nversion: 3\n').version).toBe('');
    expect(frontMatter('---\r\nversion: v1.2.0\r\n---\r\n').version).toBe(
      '1.2.0',
    );
  });

  it('parses git status and log output', () => {
    expect([...parseStatus(' M a/b.md\0R  new.md\0old.md\0?? c.md\0')]).toEqual(
      ['a/b.md', 'new.md', 'c.md'],
    );
    const log = parseLog(
      '\x1e2026-01-02T00:00:00Z\x1fNewer\n\nx.md\n\x1e2026-01-01T00:00:00Z\x1fOlder\n\nx.md\ny.md\n',
    );
    expect(log.get('x.md')).toEqual({
      at: '2026-01-02T00:00:00Z',
      subject: 'Newer',
    });
    expect(log.get('y.md')?.subject).toBe('Older');
    expect(repoRelative('C:/r', 'C:\\R\\a\\b.md')).toBe('a/b.md');
    expect(repoRelative('C:/r', 'C:/other/b.md')).toBeNull();
  });

  it('matches CHANGELOG lines by whole name', () => {
    const lines = parseChangelog(
      '| 2026-01-01 | Change plan-x | Why one | none |\n| 2026-01-02 | Change plan | Why two | none |\n',
    );
    expect(changelogReason(lines, 'plan')).toBe('2026-01-02: Why two');
    expect(changelogReason(lines, 'plan-x')).toBe('2026-01-01: Why one');
    expect(changelogReason(lines, 'other')).toBe('');
  });

  it('allows only SKILL.md and rule Markdown names', () => {
    expect(allowedCatalogFile('SKILL.md', 'skill')).toBe(true);
    expect(allowedCatalogFile('notes.md', 'skill')).toBe(false);
    expect(allowedCatalogFile('rule.md', 'rule')).toBe(true);
    for (const bad of [
      '.env',
      'api-key.md',
      'token.md',
      'my-secrets.md',
      'credentials.md',
    ])
      expect(allowedCatalogFile(bad, 'rule')).toBe(false);
  });

  it('finds agent-skills next to the Tasks folder unless named', () => {
    expect(agentSkillsFolder('C:/x/tasks', {})).toBe(
      path.join('C:/x', 'agent-skills'),
    );
    expect(agentSkillsFolder('', {})).toBe('');
    expect(
      agentSkillsFolder('C:/x/tasks', { AGENT_OPS_SKILLS_DIR: 'D:/s' }),
    ).toBe('D:/s');
    // A relative name is taken from the home folder, not the working folder.
    expect(
      agentSkillsFolder(
        'C:/x/tasks',
        { AGENT_OPS_SKILLS_DIR: 'repo/agent-skills' },
        path.resolve('/home-folder'),
      ),
    ).toBe(path.resolve('/home-folder', 'repo', 'agent-skills'));
  });

  it('compares dotted versions numerically', () => {
    expect(compareVersions('10', '9')).toBeGreaterThan(0);
    expect(compareVersions('1.0', '1')).toBe(0);
    expect(compareVersions('0.9', '1.0')).toBeLessThan(0);
  });
});
