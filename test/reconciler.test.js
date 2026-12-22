import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ForeignChangesError, NEXT, STATE, branchForFlag, reconcileFlag } from '../src/state/reconciler.js';
import { STATUS, Store } from '../src/state/store.js';
import { createTargetRepo } from './helpers/target-repo.js';

const FLAG = 'new-checkout';
const BRANCH = `ghostflag/${FLAG}`;

let repo;
let store;
let github;

/** Stands in for GitHub only. Git is real in every test. */
function createFakeGitHub() {
  const pulls = [];
  const created = [];
  return {
    pulls,
    created,
    findPullRequests: async () => [...pulls],
    async createPullRequest(request) {
      const pull = { number: 100 + created.length, isOpen: true, isMerged: false, headSha: 'from-github' };
      created.push(request);
      pulls.push(pull);
      return pull;
    },
  };
}

beforeEach(() => {
  repo = createTargetRepo({ 'flags.json': [{ id: FLAG }], 'src/app.js': 'original\n' });
  store = new Store(':memory:');
  store.saveFlag(FLAG, { status: STATUS.QUEUED });
  github = createFakeGitHub();
});

afterEach(() => {
  store.close();
  repo.remove();
});

const reconcile = () => reconcileFlag({ flagId: FLAG, store, git: repo.git, github, baseBranch: 'main' });

function editOnFlagBranch() {
  repo.raw('checkout', '--quiet', '-b', BRANCH);
  repo.write({ 'src/app.js': 'cleaned\n' });
}

function commitOnFlagBranch(trailer = `GhostFlag-Flag: ${FLAG}`) {
  editOnFlagBranch();
  return repo.commit(`remove flag\n\n${trailer}`);
}

function pushFlagBranch() {
  const sha = commitOnFlagBranch();
  repo.raw('push', '--quiet', 'origin', BRANCH);
  return sha;
}

const remoteSha = () => repo.git.remoteSha(BRANCH);

describe('1. NOT_STARTED', () => {
  it('proceeds to surgery', async () => {
    expect(await reconcile()).toMatchObject({
      state: STATE.NOT_STARTED,
      next: NEXT.TIRION_SURGERY,
      flag: { status: STATUS.IN_SURGERY, branch: BRANCH },
    });
  });
});

describe('2. DIRTY_WORKTREE', () => {
  it('discards edits and untracked files, then runs surgery again', async () => {
    editOnFlagBranch();
    repo.write({ 'src/untracked/new.js': 'leftover\n' });
    expect(await reconcile()).toMatchObject({ state: STATE.DIRTY_WORKTREE, next: NEXT.TIRION_SURGERY });
    expect(repo.git.isDirty()).toBe(false);
    expect(existsSync(join(repo.cwd, 'src/untracked'))).toBe(false);
  });

  it('detects a worktree whose only change is an untracked file', async () => {
    repo.raw('checkout', '--quiet', '-b', BRANCH);
    repo.write({ 'new.js': 'leftover\n' });
    expect(await reconcile()).toMatchObject({ state: STATE.DIRTY_WORKTREE, next: NEXT.TIRION_SURGERY });
    expect(repo.git.isDirty()).toBe(false);
  });

  it('never deletes uncommitted work on a branch GhostFlag does not own', async () => {
    repo.write({ 'src/app.js': 'work in progress\n' });
    await expect(reconcile()).rejects.toThrow(ForeignChangesError);
    expect(repo.git.isDirty()).toBe(true);
  });
});

describe('3. COMMITTED_UNPUSHED', () => {
  it('pushes, opens the pull request and skips surgery', async () => {
    const sha = commitOnFlagBranch();
    expect(await reconcile()).toMatchObject({
      state: STATE.COMMITTED_UNPUSHED,
      next: NEXT.SONAR_GATE,
      flag: { status: STATUS.PR_OPEN, prNumber: 100, headSha: sha },
    });
    expect(remoteSha()).toBe(sha);
    expect(github.created).toMatchObject([{ branch: BRANCH, baseBranch: 'main' }]);
  });

  it('keeps the commit and drops later uncommitted edits', async () => {
    const sha = commitOnFlagBranch();
    repo.write({ 'src/app.js': 'half-finished\n' });
    expect(await reconcile()).toMatchObject({ state: STATE.COMMITTED_UNPUSHED, flag: { headSha: sha } });
    expect(repo.git.isDirty()).toBe(false);
  });

  it('pushes a follow-up commit to the pull request that is already open', async () => {
    pushFlagBranch();
    github.pulls.push({ number: 7, isOpen: true, isMerged: false, headSha: 'old' });
    repo.write({ 'src/app.js': 'fixed\n' });
    const sha = repo.commit(`fix\n\nGhostFlag-Flag: ${FLAG}`);
    expect(await reconcile()).toMatchObject({
      state: STATE.COMMITTED_UNPUSHED,
      flag: { prNumber: 7, headSha: sha },
    });
    expect(github.created).toEqual([]);
  });

  it('ignores a commit that carries another flag’s trailer', async () => {
    commitOnFlagBranch('GhostFlag-Flag: new-checkout-v2');
    expect(await reconcile()).toMatchObject({ state: STATE.NOT_STARTED });
    expect(remoteSha()).toBeNull();
  });
});

describe('4. PUSHED_NO_PR', () => {
  it('opens exactly one pull request', async () => {
    const sha = pushFlagBranch();
    expect(await reconcile()).toMatchObject({
      state: STATE.PUSHED_NO_PR,
      next: NEXT.SONAR_GATE,
      flag: { status: STATUS.PR_OPEN, prNumber: 100, headSha: sha },
    });
    expect(github.created).toHaveLength(1);
  });

  it('adopts a pull request that appears between inspection and creation', async () => {
    pushFlagBranch();
    const late = { number: 8, isOpen: true, isMerged: false, headSha: 'late' };
    const answers = [[], [late]];
    github.findPullRequests = async () => answers.shift();
    expect(await reconcile()).toMatchObject({ state: STATE.PUSHED_NO_PR, flag: { prNumber: 8 } });
    expect(github.created).toEqual([]);
  });
});

describe('5. PR_OPEN', () => {
  it('copies the number and head SHA from GitHub and goes to the gate', async () => {
    const headSha = pushFlagBranch();
    github.pulls.push({ number: 7, isOpen: true, isMerged: false, headSha });
    store.saveFlag(FLAG, { prNumber: 1, headSha: 'stale' });
    expect(await reconcile()).toMatchObject({
      state: STATE.PR_OPEN,
      next: NEXT.SONAR_GATE,
      flag: { status: STATUS.PR_OPEN, prNumber: 7, headSha },
    });
    expect(github.created).toEqual([]);
  });
});

describe('6. PR_ALREADY_MERGED', () => {
  it('marks the flag merged and skips it', async () => {
    pushFlagBranch();
    github.pulls.push({ number: 7, isOpen: false, isMerged: true, headSha: 'merged' });
    expect(await reconcile()).toMatchObject({
      state: STATE.PR_ALREADY_MERGED,
      next: NEXT.SKIP,
      flag: { status: STATUS.MERGED, prNumber: 7 },
    });
  });
});

describe('7. TERMINAL', () => {
  it.each([STATUS.MERGED, STATUS.PR_READY, STATUS.BLOCKED, STATUS.REFUSED])(
    'skips %s without touching Git or GitHub',
    async (status) => {
      store.saveFlag(FLAG, { status });
      const untouchable = new Proxy({}, { get: () => expect.unreachable('must not be used') });
      const result = await reconcileFlag({ flagId: FLAG, store, git: untouchable, github: untouchable });
      expect(result).toMatchObject({ state: STATE.TERMINAL, next: NEXT.SKIP, flag: { status } });
    },
  );

  it('blocks a flag whose pull request a person closed, instead of opening another', async () => {
    pushFlagBranch();
    github.pulls.push({ number: 7, isOpen: false, isMerged: false, headSha: 'closed' });
    expect(await reconcile()).toMatchObject({
      state: STATE.TERMINAL,
      next: NEXT.SKIP,
      flag: { status: STATUS.BLOCKED, reason: 'pull request #7 was closed without merging' },
    });
    expect(github.created).toEqual([]);
  });
});

describe('idempotence', () => {
  it('moves from an unpushed commit to an open pull request once, however often it runs', async () => {
    commitOnFlagBranch();
    const states = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      states.push((await reconcile()).state);
    }
    expect(states).toEqual([STATE.COMMITTED_UNPUSHED, STATE.PR_OPEN, STATE.PR_OPEN]);
    expect(github.created).toHaveLength(1);
  });

  it('still pushes the commit when a rescan after a crash no longer finds the flag', async () => {
    await reconcile();
    const sha = commitOnFlagBranch();
    store.saveClassification({ queue: [], ledger: [{ flagId: FLAG, reason: 'R5: no code references found' }] });
    expect(await reconcile()).toMatchObject({ state: STATE.COMMITTED_UNPUSHED, flag: { headSha: sha } });
    expect(remoteSha()).toBe(sha);
  });

  it('refuses a flag the classifier never approved', async () => {
    const unknown = { flagId: 'unknown', store, git: repo.git, github, baseBranch: 'main' };
    await expect(reconcileFlag(unknown)).rejects.toThrow('never approved');
  });
});

describe('branchForFlag', () => {
  it('gives similar ids different, valid branches', () => {
    const branches = ['a b', 'a/b', 'a~b', 'a*b', 'a-b'].map(branchForFlag);
    expect(new Set(branches).size).toBe(5);
    for (const branch of branches) repo.raw('check-ref-format', '--branch', branch);
  });
});
