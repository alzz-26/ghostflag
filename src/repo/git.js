import { run } from '../exec.js';

export const FLAG_TRAILER = 'GhostFlag-Flag';

const nonEmptyLines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** The Git operations GhostFlag needs, bound to one local clone. */
export function createGit({ cwd, bin = 'git', remote = 'origin' }) {
  // Never wait for a password at 3 AM: fail instead.
  const options = { cwd, env: { GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } };
  const git = (...args) => run(bin, args, options).stdout;
  const succeeds = (...args) => run(bin, args, { ...options, allowExitCodes: [0, 1] }).exitCode === 0;

  return {
    /** Tracked files plus untracked ones that are not ignored, with forward slashes. */
    listFiles() {
      const output = git('ls-files', '-z', '--cached', '--others', '--exclude-standard');
      return [...new Set(output.split('\0').filter(Boolean))];
    },
    fetch: () => git('fetch', '--prune', remote),
    currentBranch: () => git('branch', '--show-current').trim(),
    isDirty: () => git('status', '--porcelain', '--untracked-files=all').trim() !== '',
    discardChanges() {
      git('reset', '--hard');
      git('clean', '-fd');
    },
    localSha(branch) {
      const { stdout } = run(bin, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], {
        ...options,
        allowExitCodes: [0, 1],
      });
      return stdout.trim() || null;
    },
    /** Asks the remote itself, because a local tracking ref can be out of date. */
    remoteSha(branch) {
      return git('ls-remote', remote, `refs/heads/${branch}`).split('\t')[0].trim() || null;
    },
    isAncestor: (ancestor, descendant) => succeeds('merge-base', '--is-ancestor', ancestor, descendant),
    /** Whether `branch` has a commit of its own that carries this flag's trailer. */
    hasFlagCommit(branch, baseBranch, flagId) {
      const format = `--format=%(trailers:key=${FLAG_TRAILER},valueonly)`;
      const range = `refs/remotes/${remote}/${baseBranch}..refs/heads/${branch}`;
      return nonEmptyLines(git('log', format, range)).includes(flagId);
    },
    push: (branch) => git('push', remote, `refs/heads/${branch}:refs/heads/${branch}`),
  };
}
