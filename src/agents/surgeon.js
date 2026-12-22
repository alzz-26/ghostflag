import { existsSync } from 'node:fs';
import { FLAG_TRAILER } from '../repo/git.js';
import { FLAGS_FILE, removeFlag } from '../repo/flags-file.js';
import { NEXT, branchForFlag, claimWorktree } from '../state/reconciler.js';
import { STATUS } from '../state/store.js';
import { repairPrompt, surgeryPrompt } from '../worker/prompts.js';
import { WorkerUnavailableError } from '../worker/tirion.js';
import { buildManifest, measureFiles, scanRepository } from './archaeologist.js';
import { classify } from './classifier.js';
import { checkDiffScope } from './diff-scope.js';

export const FAILURE = Object.freeze({
  DIFF_SCOPE_VIOLATION: 'DIFF_SCOPE_VIOLATION',
  SURVIVING_TEST_FAILURE: 'SURVIVING_TEST_FAILURE',
  TEST_FAILURE: 'TEST_FAILURE',
  TEST_RUN_FAILED: 'TEST_RUN_FAILED',
  WORKER_FAILED: 'WORKER_FAILED',
  WORKER_LEFT_BRANCH: 'WORKER_LEFT_BRANCH',
  REBASE_CONFLICT: 'REBASE_CONFLICT',
  WINNING_VALUE_CONFLICT: 'WINNING_VALUE_CONFLICT',
});

const retryable = (code, details) => ({ code, details, retryable: true });
const final = (code, details) => ({ code, details, retryable: false });

/** Tests outside the manifest describe behaviour that must survive, so their failure ends the attempt. */
export function judgeTests({ passed, failedFiles, tail }, manifestFiles) {
  if (passed) return null;
  if (failedFiles.length === 0) return final(FAILURE.TEST_RUN_FAILED, [`npm test failed: ${tail}`]);
  const surviving = failedFiles.filter((file) => !manifestFiles.includes(file));
  if (surviving.length > 0) {
    return final(FAILURE.SURVIVING_TEST_FAILURE, surviving.map((file) => `${file} fails without the flag`));
  }
  return retryable(FAILURE.TEST_FAILURE, [...failedFiles.map((file) => `${file} fails`), tail]);
}

function commitMessage(subject, flagId) {
  return `chore(flags): ${subject} ${flagId}\n\n${FLAG_TRAILER}: ${flagId}`;
}

/**
 * Removes one flag on its own branch. Node edits flags.json, Tirion edits the code, and Node then
 * decides from the diff, a new scan and the target's own tests whether the result may be committed.
 */
export function createSurgeon({ config, store, git, worker, lessons, runTests, block }) {
  const { targetRepoPath: repoPath, baseBranch, accessors } = config;
  const event = (flagId, type, message) => store.addEvent({ flagId, type, message });

  /** Judges what is checked out now against the base branch. Returns null when it may ship. */
  function verify(flagId) {
    const { files, winningValue } = store.getMetrics(flagId);
    const base = git.mergeBase(baseBranch);
    const scan = scanRepository({ repoPath, git, accessors, ids: [flagId] });
    const violations = checkDiffScope({ repoPath, git, base, scan, flagId, manifestFiles: files, winningValue });
    if (violations.length > 0) return retryable(FAILURE.DIFF_SCOPE_VIOLATION, violations);
    event(flagId, 'DIFF_SCOPE_PASSED', 'every change is inside the Flag Manifest and no reference is left');

    const failure = judgeTests(runTests(), files);
    if (failure) return failure;
    event(flagId, 'TESTS_PASSED', 'npm test passed in the target repository');
    store.mergeMetrics(flagId, { after: measureFiles(scan, files) });
    return null;
  }

  /** Runs Tirion and takes back any commit it made, so that only verified work is ever committed. */
  async function runWorker(flagId, prompt) {
    const branch = git.currentBranch();
    const head = git.headSha();
    event(flagId, 'TIRION_STARTED', `on ${branch}`);
    const { ok, timedOut, detail } = await worker.run(prompt);
    event(flagId, 'TIRION_FINISHED', ok ? 'exit code 0' : detail);
    if (git.currentBranch() !== branch) return final(FAILURE.WORKER_LEFT_BRANCH, [`Tirion left ${branch}`]);
    if (git.headSha() !== head) git.uncommitTo(head);
    if (timedOut) return retryable(FAILURE.WORKER_FAILED, [detail]);
    // An error before the first edit, such as a missing sign-in, says nothing about the flag.
    const isUntouched = git.changedFiles(head).every((file) => file === FLAGS_FILE);
    if (!ok && isUntouched) throw new WorkerUnavailableError(detail);
    // Tirion also exits with an error when it leaves a surviving test failing, as it was told to.
    // So once there are edits, the checks judge them and the exit code does not.
    return null;
  }

  function refuse(flagId, reason) {
    store.saveFlag(flagId, { status: STATUS.REFUSED, reason });
    event(flagId, 'REFUSED', reason);
  }

  /** Starts the branch from the newest base and checks the flag again there. Returns null if refused. */
  function prepare(flagId) {
    claimWorktree(git);
    git.fetch();
    git.startBranch(branchForFlag(flagId), baseBranch);
    const { queue, ledger } = classify(buildManifest({ repoPath, git, accessors }));
    const entry = queue.find(({ id }) => id === flagId);
    if (!entry) {
      const refusal = ledger.find((item) => item.flagId === flagId);
      refuse(flagId, refusal?.reason ?? 'the flag is no longer listed in flags.json');
      return null;
    }
    const { files, baseline, winningValue } = entry;
    store.mergeMetrics(flagId, { files, baseline, winningValue });
    return entry;
  }

  async function removeOnce({ id, files, rollout, winningValue, staticReferences }, previousFailure) {
    if (winningValue !== (rollout === 100)) {
      const detail = `winningValue is ${winningValue} but the rollout is ${rollout}% everywhere`;
      return final(FAILURE.WINNING_VALUE_CONFLICT, [detail]);
    }
    removeFlag(repoPath, id);
    const prompt = surgeryPrompt({
      flagId: id,
      winningValue,
      files,
      references: staticReferences,
      lessons: await lessons.recall(),
      failure: previousFailure,
    });
    return (await runWorker(id, prompt)) ?? verify(id);
  }

  /** Commits verified work. When the base branch moved meanwhile, rebases and verifies again. */
  function commit(flagId) {
    git.commitAll(commitMessage('remove stale flag', flagId));
    git.fetch();
    if (!git.containsBase(baseBranch)) {
      if (!git.rebaseOnto(baseBranch)) {
        return retryable(FAILURE.REBASE_CONFLICT, [`${baseBranch} moved and the change no longer applies`]);
      }
      event(flagId, 'REBASED', `onto the newest ${baseBranch}`);
      const failure = verify(flagId);
      if (failure) return failure;
    }
    markVerified(flagId);
    return null;
  }

  function markVerified(flagId) {
    const verifiedSha = git.headSha();
    store.mergeMetrics(flagId, { verifiedSha });
    event(flagId, 'COMMITTED', verifiedSha);
  }

  async function giveUp(flagId, failure) {
    claimWorktree(git);
    await block(flagId, failure);
    return NEXT.SKIP;
  }

  return {
    /** Removes the flag, retrying once with the exact errors. Returns the next step of the crew. */
    async operate(flagId) {
      let failure = null;
      do {
        if (failure) event(flagId, 'RETRY', `${failure.code}: ${failure.details.join('; ')}`);
        const entry = prepare(flagId);
        if (!entry) return NEXT.SKIP;
        failure = (await removeOnce(entry, failure)) ?? commit(flagId);
      } while (failure?.retryable && store.takeRetry(flagId));
      return failure ? giveUp(flagId, failure) : NEXT.SONAR_GATE;
    },

    /** Checks a pushed commit that this database has no verification for. */
    verifyPushed(flagId) {
      claimWorktree(git);
      const branch = branchForFlag(flagId);
      git.startBranch(branch, branch);
      const failure = verify(flagId);
      if (!failure) markVerified(flagId);
      return failure;
    },

    /** Fixes what the gate reported, as a new commit on the pushed branch. Returns null on success. */
    async repair(flagId, failure) {
      claimWorktree(git);
      const branch = branchForFlag(flagId);
      git.startBranch(branch, branch);
      const { files } = store.getMetrics(flagId);
      const present = files.filter((file) => existsSync(`${repoPath}/${file}`));
      const problem = (await runWorker(flagId, repairPrompt({ flagId, files: present, failure }))) ?? verify(flagId);
      if (problem) return problem;
      if (git.commitAll(commitMessage('address quality gate findings for', flagId)) === null) return failure;
      markVerified(flagId);
      return null;
    },
  };
}
