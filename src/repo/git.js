import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from '../exec.js';

export const FLAG_TRAILER = 'GhostFlag-Flag';

const nonEmptyLines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean);
const nulSeparated = (text) => text.split('\0').filter(Boolean);

/** The Git operations GhostFlag needs, bound to one local clone. */
export function createGit({ cwd, bin = 'git', remote = 'origin' }) {
  // Never wait for a password or an editor at 3 AM: fail instead.
  const env = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_EDITOR: 'true', LC_ALL: 'C' };
  const options = { cwd, env };
  const git = (...args) => run(bin, args, options).stdout;
  const succeeds = (...args) => run(bin, args, { ...options, allowExitCodes: [0, 1] }).exitCode === 0;
  const tracking = (branch) => `refs/remotes/${remote}/${branch}`;
  const headSha = () => git('rev-parse', 'HEAD').trim();

  return {
    headSha,
    /** Tracked files plus untracked ones that are not ignored, with forward slashes. */
    listFiles() {
      const output = git('ls-files', '-z', '--cached', '--others', '--exclude-standard');
      return [...new Set(nulSeparated(output))];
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
      const range = `${tracking(baseBranch)}..refs/heads/${branch}`;
      return nonEmptyLines(git('log', format, range)).includes(flagId);
    },
    push: (branch) => git('push', remote, `refs/heads/${branch}:refs/heads/${branch}`),

    checkout: (branch) => git('checkout', '--quiet', branch),
    /** Shows the newest base branch without moving anyone's local branch. */
    checkoutBase: (baseBranch) => git('checkout', '--quiet', '--detach', tracking(baseBranch)),
    /** Creates `branch` at the newest `from` branch on the remote, or resets it to that. */
    startBranch: (branch, from) => git('checkout', '--quiet', '--no-track', '-B', branch, tracking(from)),
    mergeBase: (baseBranch) => git('merge-base', tracking(baseBranch), 'HEAD').trim(),
    readAt: (sha, file) => git('show', `${sha}:${file}`),
    /** Every file that differs from `sha`, committed or not, untracked files included. */
    changedFiles(sha) {
      const tracked = git('diff', '--name-only', '--no-renames', '-z', sha);
      const untracked = git('ls-files', '-z', '--others', '--exclude-standard');
      return [...new Set([...nulSeparated(tracked), ...nulSeparated(untracked)])];
    },
    /** Turns commits made after `sha` back into uncommitted changes. */
    uncommitTo: (sha) => git('reset', '--soft', sha),
    /** Commits everything and returns the new SHA, or null when there is nothing to commit. */
    commitAll(message) {
      git('add', '--all');
      if (succeeds('diff', '--cached', '--quiet')) return null;
      git('commit', '--quiet', '-m', message);
      return headSha();
    },
    containsBase: (baseBranch) => succeeds('merge-base', '--is-ancestor', tracking(baseBranch), 'HEAD'),
    /** Rebases onto the newest base branch. On a conflict it changes nothing and returns false. */
    rebaseOnto(baseBranch) {
      try {
        git('rebase', tracking(baseBranch));
        return true;
      } catch {
        git('rebase', '--abort');
        return false;
      }
    },
    /** Undoes a rebase that a crash cut short, if it was rebasing a branch with this prefix. */
    abortInterruptedRebase(prefix) {
      const state = resolve(cwd, git('rev-parse', '--git-path', 'rebase-merge').trim());
      const headName = join(state, 'head-name');
      if (!existsSync(headName)) return false;
      if (!readFileSync(headName, 'utf8').startsWith(`refs/heads/${prefix}`)) return false;
      git('rebase', '--abort');
      return true;
    },
  };
}
