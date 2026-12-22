import { MERGE_POLICY } from '../config.js';
import { NEXT } from '../state/reconciler.js';
import { STATUS } from '../state/store.js';

export const PASSED_LABEL = 'sonar-gate-passed';
export const READY_LABEL = 'ready-for-human-merge';

// "SonarCloud", "SonarQube" or "SonarQube Cloud", as the product has been named over time.
const SONAR_CHECK = /Sonar(?:Cloud|Qube|Qube Cloud) Code Analysis/i;

/**
 * Waits until Sonar has finished analysing exactly `headSha`. A result for an older commit of the
 * same pull request never counts.
 * @returns {Promise<{ conclusion: string } | null>} null when the time is up
 */
export async function waitForSonarCheck({ github, headSha, timeoutMs, pollMs, sleep, now = Date.now }) {
  const deadline = now() + timeoutMs;
  for (;;) {
    const checks = (await github.listCheckRuns(headSha)).filter(
      (check) => SONAR_CHECK.test(check.name) && check.headSha === headSha,
    );
    if (checks.length > 0 && checks.every(({ status }) => status === 'completed')) return checks[0];
    if (now() + pollMs > deadline) return null;
    await sleep(pollMs);
  }
}

function describeIncrease(name, measured) {
  if (!measured || measured.after <= measured.before) return [];
  return [`${name} rose from ${measured.before} to ${measured.after}`];
}

/** Lists every reason the analysis is not good enough. An empty list means it passed. */
export function findGateProblems(analysis, { baseline, after }) {
  const problems = [];
  if (analysis.gate !== 'OK') problems.push(`the quality gate is ${analysis.gate}`);
  if (analysis.issueCount > 0) problems.push(`${analysis.issueCount} new Sonar issues`, ...analysis.issues);
  if (analysis.newViolations > 0) problems.push(`Sonar counts ${analysis.newViolations} new violations`);
  return [
    ...problems,
    ...describeIncrease('Sonar cognitive complexity', analysis.cognitiveComplexity),
    ...describeIncrease('AST complexity', { before: baseline.complexity, after: after.complexity }),
  ];
}

/** Publishes a cleaned flag and lets it through only on evidence about the exact commit on GitHub. */
export function createGatekeeper({ config, store, github, sonar, surgeon, reconcile, block, sleep, now }) {
  const event = (flagId, type, message) => store.addEvent({ flagId, type, message });

  async function inspect({ id: flagId, headSha, prNumber }) {
    if (store.getMetrics(flagId).verifiedSha !== headSha) {
      const failure = surgeon.verifyPushed(flagId);
      if (failure) return failure;
    }
    event(flagId, 'SONAR_WAITING', `for the analysis of ${headSha}`);
    const { sonarGateTimeoutMs: timeoutMs, sonarPollMs: pollMs } = config;
    const check = await waitForSonarCheck({ github, headSha, timeoutMs, pollMs, sleep, now });
    if (!check) {
      const detail = `no completed Sonar analysis of ${headSha} within ${Math.round(timeoutMs / 1000)} seconds`;
      return { code: 'SONAR_GATE_TIMEOUT', details: [detail], retryable: false };
    }

    const metrics = store.getMetrics(flagId);
    const analysis = await sonar.inspectPullRequest(prNumber, metrics.files);
    store.mergeMetrics(flagId, { sonar: { ...analysis, headSha } });
    const details = findGateProblems(analysis, metrics);
    event(flagId, 'SONAR_RESULT', `${headSha} ${details.length > 0 ? details.join('; ') : 'passed'}`);
    return details.length > 0 ? { code: 'SONAR_GATE_FAILED', details, retryable: true } : null;
  }

  async function approve({ id: flagId, headSha, prNumber }) {
    const pull = await github.getPullRequest(prNumber);
    if (!pull.isOpen || pull.headSha !== headSha) {
      throw new Error(`pull request #${prNumber} changed while ${headSha} was being checked`);
    }
    const isAutomatic = config.mergePolicy === MERGE_POLICY.AUTO_MERGE;
    await github.addLabels(prNumber, isAutomatic ? [PASSED_LABEL] : [PASSED_LABEL, READY_LABEL]);
    if (isAutomatic) await github.mergePullRequest({ number: prNumber, headSha });
    const status = isAutomatic ? STATUS.MERGED : STATUS.PR_READY;
    store.saveFlag(flagId, { status, reason: null });
    event(flagId, status, `pull request #${prNumber} at ${headSha}`);
  }

  return {
    /** Pushes, opens or reuses the pull request, and judges it. Returns the next step of the crew. */
    async judge(flagId) {
      for (;;) {
        const { next, flag } = await reconcile(flagId);
        if (next !== NEXT.SONAR_GATE) return next;
        const failure = await inspect(flag);
        if (!failure) {
          await approve(flag);
          return NEXT.SKIP;
        }
        if (!failure.retryable || !store.takeRetry(flagId)) {
          await block(flagId, failure);
          return NEXT.SKIP;
        }
        event(flagId, 'RETRY', `${failure.code}: ${failure.details.join('; ')}`);
        const repairFailure = await surgeon.repair(flagId, failure);
        if (repairFailure) {
          await block(flagId, repairFailure);
          return NEXT.SKIP;
        }
      }
    },
  };
}
