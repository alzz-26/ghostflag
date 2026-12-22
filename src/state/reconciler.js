import { describePullRequest } from '../agents/pull-request.js';
import { STATUS, TERMINAL_STATUSES } from './store.js';

export const STATE = Object.freeze({
  NOT_STARTED: 'NOT_STARTED',
  DIRTY_WORKTREE: 'DIRTY_WORKTREE',
  COMMITTED_UNPUSHED: 'COMMITTED_UNPUSHED',
  PUSHED_NO_PR: 'PUSHED_NO_PR',
  PR_OPEN: 'PR_OPEN',
  PR_ALREADY_MERGED: 'PR_ALREADY_MERGED',
  TERMINAL: 'TERMINAL',
});

export const NEXT = Object.freeze({
  TIRION_SURGERY: 'TIRION_SURGERY',
  SONAR_GATE: 'SONAR_GATE',
  SKIP: 'SKIP',
});

export const BRANCH_PREFIX = 'ghostflag/';

/** Uncommitted work on a branch GhostFlag does not own. It may be a person's, so it is never deleted. */
export class ForeignChangesError extends Error {
  constructor(branch) {
    super(
      `The target repository has uncommitted changes on "${branch || 'a detached HEAD'}", which GhostFlag ` +
        'did not make. Commit or stash them, then run again.',
    );
    this.name = 'ForeignChangesError';
  }
}

/** Gives each flag its own branch. Encoding keeps two different ids from sharing one. */
export function branchForFlag(flagId) {
  const encoded = encodeURIComponent(flagId).replaceAll('~', '%7E').replaceAll('*', '%2A');
  return `${BRANCH_PREFIX}${encoded}`;
}

/** Makes the worktree clean before a checkout, or throws when the changes in it are not GhostFlag's. */
export function claimWorktree(git) {
  if (!git.isDirty()) return;
  const branch = git.currentBranch();
  if (!branch.startsWith(BRANCH_PREFIX)) throw new ForeignChangesError(branch);
  git.discardChanges();
}

function isPushed(git, localSha, remoteSha) {
  if (localSha === null || remoteSha === null) return remoteSha !== null;
  return localSha === remoteSha || git.isAncestor(localSha, remoteSha);
}

/** Collects what Git and GitHub say about a flag. The database is only a cache of these facts. */
async function inspect({ flagId, branch, git, github, baseBranch }) {
  git.fetch();
  const localSha = git.localSha(branch);
  const remoteSha = git.remoteSha(branch);
  const currentBranch = git.currentBranch();
  const pulls = await github.findPullRequests(branch);
  return {
    currentBranch,
    remoteSha,
    localSha,
    isDirty: git.isDirty(),
    isOurs: currentBranch.startsWith(BRANCH_PREFIX),
    hasCommit: localSha !== null && git.hasFlagCommit(branch, baseBranch, flagId),
    isPushed: isPushed(git, localSha, remoteSha),
    mergedPull: pulls.find((pull) => pull.isMerged) ?? null,
    openPull: pulls.find((pull) => pull.isOpen) ?? null,
    closedPull: pulls.find((pull) => !pull.isOpen && !pull.isMerged) ?? null,
  };
}

/**
 * Names the state the facts describe. Order matters: a finished pull request outranks leftovers in
 * the clone, and an unpushed commit outranks an open pull request that does not contain it yet.
 */
export function detectState(facts) {
  if (facts.mergedPull) return STATE.PR_ALREADY_MERGED;
  if (facts.closedPull && !facts.openPull) return STATE.TERMINAL;
  if (facts.hasCommit && !facts.isPushed) return STATE.COMMITTED_UNPUSHED;
  if (facts.openPull) return STATE.PR_OPEN;
  if (facts.remoteSha) return STATE.PUSHED_NO_PR;
  return facts.isDirty ? STATE.DIRTY_WORKTREE : STATE.NOT_STARTED;
}

/** Leaving QUEUED keeps a rescan of the half-cleaned branch from refusing the flag after a crash. */
function startSurgery({ save, branch }) {
  save({ status: STATUS.IN_SURGERY, branch });
  return NEXT.TIRION_SURGERY;
}

function restartSurgery(context) {
  if (!context.facts.isOurs) throw new ForeignChangesError(context.facts.currentBranch);
  return startSurgery(context);
}

/** Looks for an open pull request again right before creating one, so a crash cannot cause two. */
async function openPullRequest({ flagId, branch, github, baseBranch, mergePolicy, store, save }, headSha) {
  const existing = (await github.findPullRequests(branch)).find((pull) => pull.isOpen);
  const pull =
    existing ??
    (await github.createPullRequest({
      branch,
      baseBranch,
      ...describePullRequest({ flagId, metrics: store.getMetrics(flagId), mergePolicy }),
    }));
  save({ status: STATUS.PR_OPEN, branch, prNumber: pull.number, headSha });
  return NEXT.SONAR_GATE;
}

function pushThenOpen(context) {
  const { git, branch, facts, save } = context;
  git.push(branch);
  save({ status: STATUS.PUSHED, branch, headSha: facts.localSha });
  return openPullRequest(context, facts.localSha);
}

function adoptPullRequest({ facts, branch, save }) {
  const { number, headSha } = facts.openPull;
  save({ status: STATUS.PR_OPEN, branch, prNumber: number, headSha });
  return NEXT.SONAR_GATE;
}

function recordMerge({ facts, branch, save }) {
  const { number, headSha } = facts.mergedPull;
  save({ status: STATUS.MERGED, branch, prNumber: number, headSha });
  return NEXT.SKIP;
}

/** A person closed the pull request without merging it, so GhostFlag does not open another. */
function recordRejection({ facts, branch, save }) {
  const { number, headSha } = facts.closedPull;
  const reason = `pull request #${number} was closed without merging`;
  save({ status: STATUS.BLOCKED, branch, prNumber: number, headSha, reason });
  return NEXT.SKIP;
}

const HANDLERS = {
  [STATE.NOT_STARTED]: startSurgery,
  [STATE.DIRTY_WORKTREE]: restartSurgery,
  [STATE.COMMITTED_UNPUSHED]: pushThenOpen,
  [STATE.PUSHED_NO_PR]: (context) => openPullRequest(context, context.facts.remoteSha),
  [STATE.PR_OPEN]: adoptPullRequest,
  [STATE.PR_ALREADY_MERGED]: recordMerge,
  [STATE.TERMINAL]: recordRejection,
};

/**
 * Works out where a flag's cleanup stopped, finishes the interrupted step, and says what to do next.
 * Running it again after a crash at any point is safe.
 */
export async function reconcileFlag({ flagId, store, git, github, baseBranch, mergePolicy }) {
  const record = store.getFlag(flagId);
  if (!record) throw new Error(`Flag "${flagId}" was never approved by the classifier`);
  if (TERMINAL_STATUSES.has(record.status)) {
    return { state: STATE.TERMINAL, next: NEXT.SKIP, flag: record };
  }

  const branch = branchForFlag(flagId);
  const facts = await inspect({ flagId, branch, git, github, baseBranch });
  const state = detectState(facts);
  store.addEvent({ flagId, type: 'RECONCILE', message: `detected ${state}` });

  // Edits left on a GhostFlag branch come from an interrupted run and must not leak into the next flag.
  if (facts.isDirty && facts.isOurs) {
    git.discardChanges();
    store.addEvent({ flagId, type: 'WORKTREE_RESET', message: `discarded leftovers on ${facts.currentBranch}` });
  }

  const save = (changes) => store.saveFlag(flagId, changes);
  const context = { flagId, branch, facts, git, github, baseBranch, mergePolicy, store, save };
  const next = await HANDLERS[state](context);
  return { state, next, flag: store.getFlag(flagId) };
}
