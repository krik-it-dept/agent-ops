// The backup repository the owner sets in Settings > Backup: a GitHub repo
// given as owner/name or as its https github.com URL, the branch it receives
// and, for a repo owned by an organization, the gh account that signs in.
// Everything here is pure and checked strictly, because the result is placed
// in a git URL and in gh arguments.

/** A GitHub login or organization: 1-39 letters, digits or single hyphens inside. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/** A GitHub repository name: 1-100 letters, digits, '.', '_' or '-'. */
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

export interface RepoName {
  owner: string;
  name: string;
}

/** validLogin says whether `text` is a GitHub account or organization name. */
export function validLogin(text: string): boolean {
  return LOGIN.test(text);
}

function validName(name: string): boolean {
  return (
    NAME.test(name) &&
    name !== '.' &&
    name !== '..' &&
    !/\.git$/i.test(name) &&
    // gh and git treat a leading '-' as an option.
    !name.startsWith('-')
  );
}

/**
 * parseRepo reads `owner/name`, `https://github.com/owner/name`, with an
 * optional `.git` and a trailing slash, or null. Only https on the host
 * github.com is accepted: no user, password, port, query or fragment.
 */
export function parseRepo(input: string): RepoName | null {
  if (/\p{Cc}/u.test(input)) return null;
  const text = input.trim();
  if (!text || text.length > 300 || /\s/.test(text)) return null;
  let path = text;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    const match = /^https:\/\/github\.com\/([^?#]*)$/i.exec(text);
    if (!match) return null;
    path = match[1]!;
  }
  path = path.replace(/\/$/, '').replace(/\.git$/i, '');
  const parts = path.split('/');
  if (parts.length !== 2) return null;
  const [owner, name] = parts as [string, string];
  if (!validLogin(owner) || !validName(name)) return null;
  return { owner, name };
}

/** `owner/name`. */
export const slugOf = (repo: RepoName) => `${repo.owner}/${repo.name}`;

/** The only URL the backup pushes to. */
export const repoUrl = (repo: RepoName) =>
  `https://github.com/${repo.owner}/${repo.name}.git`;

/**
 * validBranch says whether `name` is a branch name git accepts
 * (git check-ref-format --branch), limited to plain characters.
 */
export function validBranch(name: string): boolean {
  return (
    /^[A-Za-z0-9._/-]{1,200}$/.test(name) &&
    !name.startsWith('-') &&
    !name.startsWith('/') &&
    !name.endsWith('/') &&
    !name.endsWith('.') &&
    !name.includes('..') &&
    !name.includes('//') &&
    name !== 'HEAD' &&
    name
      .split('/')
      .every((part) => !part.startsWith('.') && !/\.lock$/i.test(part))
  );
}

/** The backup's own branch when the owner names no other. */
export const DEFAULT_BRANCH = 'agent-ops-backup';

/** What is saved in Agent Ops' config. Empty repo: nothing is backed up. */
export interface BackupTargetSetting {
  /** owner/name, or '' when no backup repository is set. */
  repo: string;
  /** The branch the repository receives; '' means DEFAULT_BRANCH. */
  branch: string;
  /** The gh account that pushes; '' means the repository owner. */
  signInAs: string;
}

export const NO_TARGET: BackupTargetSetting = {
  repo: '',
  branch: '',
  signInAs: '',
};

/**
 * checkTarget turns what the owner typed into the saved setting, or throws a
 * plain sentence. The repo is stored as owner/name, whatever form was typed.
 */
export function checkTarget(input: BackupTargetSetting): BackupTargetSetting {
  const repoText = input.repo.trim();
  const branch = input.branch.trim();
  const signInAs = input.signInAs.trim();
  if (!repoText) {
    if (branch || signInAs)
      throw new Error(
        'Set the backup repository first, or clear the branch and account too.',
      );
    return { ...NO_TARGET };
  }
  const repo = parseRepo(repoText);
  if (!repo)
    throw new Error(
      'Enter the backup repository as owner/name or as https://github.com/owner/name.',
    );
  if (branch && !validBranch(branch))
    throw new Error(
      'The branch name is not valid. Use letters, digits, ".", "_", "-" and "/".',
    );
  if (signInAs && !validLogin(signInAs))
    throw new Error('The sign-in account is not a valid GitHub account name.');
  return {
    repo: slugOf(repo),
    branch,
    signInAs:
      signInAs.toLowerCase() === repo.owner.toLowerCase() ? '' : signInAs,
  };
}

/** readTarget keeps a saved setting only when every part is still valid. */
export function readTarget(raw: unknown): BackupTargetSetting {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { ...NO_TARGET };
  const r = raw as Record<string, unknown>;
  try {
    return checkTarget({
      repo: typeof r.repo === 'string' ? r.repo : '',
      branch: typeof r.branch === 'string' ? r.branch : '',
      signInAs: typeof r.signInAs === 'string' ? r.signInAs : '',
    });
  } catch {
    return { ...NO_TARGET };
  }
}

/** The account that pushes to `setting`: the sign-in account, else the owner. */
export function pushAccount(setting: BackupTargetSetting): string {
  if (setting.signInAs) return setting.signInAs;
  return parseRepo(setting.repo)?.owner ?? '';
}
