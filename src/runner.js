import { buildManifest } from './agents/archaeologist.js';
import { classify } from './agents/classifier.js';
import { BRANCH_PREFIX, ForeignChangesError, claimWorktree } from './state/reconciler.js';
import { IN_FLIGHT_STATUSES, STATUS } from './state/store.js';

/** Creates the function that does one round of work: finish old work, scan, then work the queue. */
export function createTick({ config, store, git, crew, signal, writeReport }) {
  const { targetRepoPath: repoPath, baseBranch, accessors } = config;

  /** One flag's trouble must not cost the others their night. The next tick tries it again. */
  async function cleanSafely(flagId) {
    if (signal.aborted) return;
    try {
      await crew.clean(flagId);
    } catch (error) {
      if (error instanceof ForeignChangesError) throw error;
      store.addEvent({ flagId, type: 'ERROR', message: error.message });
    }
  }

  async function finishInterrupted() {
    if (git.abortInterruptedRebase(BRANCH_PREFIX)) {
      store.addEvent({ type: 'REBASE_ABORTED', message: 'undid a rebase that a crash cut short' });
    }
    const interrupted = store.listFlags().filter(({ status }) => IN_FLIGHT_STATUSES.has(status));
    for (const { id } of interrupted) await cleanSafely(id);
  }

  function scan() {
    claimWorktree(git);
    git.fetch();
    git.checkoutBase(baseBranch);
    const verdicts = classify(buildManifest({ repoPath, git, accessors }));
    store.saveClassification(verdicts);
    const { queue, ledger } = verdicts;
    store.addEvent({ type: 'SCANNED', message: `${queue.length} flags approved, ${ledger.length} refused` });
    return queue.map(({ id }) => id);
  }

  async function work() {
    await finishInterrupted();
    if (signal.aborted) return;
    for (const id of scan()) {
      if (store.getFlag(id).status === STATUS.QUEUED) await cleanSafely(id);
    }
    if (signal.aborted) return;
    claimWorktree(git);
    git.checkout(baseBranch);
  }

  return async function tick() {
    store.addEvent({ type: 'TICK_STARTED', message: `target ${repoPath}` });
    try {
      await work();
    } catch (error) {
      store.addEvent({ type: 'ERROR', message: error.message });
    }
    store.addEvent({ type: 'TICK_FINISHED', message: signal.aborted ? 'stopped early' : 'done' });
    writeReport();
  };
}

/** Runs a tick at once, then one whenever the schedule says so, until the night is over or stopped. */
export async function runNight({ schedule, durationMs, signal, sleep, now = Date.now }) {
  const deadline = now() + durationMs;
  await schedule.drain({ force: true });
  while (!signal.aborted && now() < deadline) {
    await sleep(Math.min(schedule.msUntilDue(), deadline - now()));
    if (!signal.aborted && now() < deadline) await schedule.drain();
  }
}
