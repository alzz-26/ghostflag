import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBlocker } from '../src/agents/blocker.js';
import { createGatekeeper, findGateProblems, waitForSonarCheck } from '../src/agents/gatekeeper.js';
import { describePullRequest } from '../src/agents/pull-request.js';
import { NEXT } from '../src/state/reconciler.js';
import { STATUS, Store } from '../src/state/store.js';
import { PASSING_ANALYSIS } from './helpers/shop.js';

const NAME = 'SonarQube Cloud Code Analysis';
const completed = (headSha, name = NAME) => ({ name, status: 'completed', conclusion: 'success', headSha });

/** A clock that only moves when something sleeps. */
function createClock() {
  let time = 0;
  return {
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
  };
}

describe('waitForSonarCheck', () => {
  const wait = (answers) => {
    const listCheckRuns = vi.fn(async () => (answers.length > 1 ? answers.shift() : answers[0]));
    const options = { github: { listCheckRuns }, headSha: 'new', timeoutMs: 100, pollMs: 10, ...createClock() };
    return { listCheckRuns, result: waitForSonarCheck(options) };
  };

  it('asks about the exact commit and waits until its analysis is completed', async () => {
    const pending = { ...completed('new'), status: 'in_progress' };
    const { listCheckRuns, result } = wait([[], [pending], [completed('new')]]);
    expect(await result).toMatchObject({ headSha: 'new' });
    expect(listCheckRuns.mock.calls).toEqual([['new'], ['new'], ['new']]);
  });

  it.each([
    ['a passing result for an older commit', completed('old')],
    ['another check on the same commit', completed('new', 'build')],
  ])('never accepts %s', async (_, check) => {
    expect(await wait([[check]]).result).toBeNull();
  });

  it('accepts both names Sonar has used', async () => {
    expect(await wait([[completed('new', 'SonarCloud Code Analysis')]]).result).not.toBeNull();
  });
});

describe('findGateProblems', () => {
  const complexity = (before, after) => ({ baseline: { complexity: before }, after: { complexity: after } });

  it('passes a clean analysis, also when Sonar measured none of the files', () => {
    expect(findGateProblems(PASSING_ANALYSIS, complexity(5, 3))).toEqual([]);
    expect(findGateProblems({ ...PASSING_ANALYSIS, cognitiveComplexity: null }, complexity(5, 5))).toEqual([]);
  });

  it.each([
    ['a failed gate', { gate: 'ERROR' }, /gate is ERROR/],
    ['a missing gate', { gate: 'NONE' }, /gate is NONE/],
    ['new issues', { issueCount: 1, issues: ['src/a.js:3 js:S1 Fix it'] }, /1 new Sonar issues/],
    ['new violations', { newViolations: 2 }, /2 new violations/],
    ['more cognitive complexity', { cognitiveComplexity: { before: 1, after: 2 } }, /cognitive complexity rose/],
  ])('reports %s', (_, change, message) => {
    expect(findGateProblems({ ...PASSING_ANALYSIS, ...change }, complexity(5, 3))[0]).toMatch(message);
  });

  it('reports a rise in AST complexity', () => {
    expect(findGateProblems(PASSING_ANALYSIS, complexity(3, 4))).toEqual(['AST complexity rose from 3 to 4']);
  });
});

describe('judge', () => {
  const FLAG = 'alpha';
  let store;
  let github;
  let surgeon;
  let headSha;
  let lessons;

  beforeEach(() => {
    store = new Store(':memory:');
    headSha = 'sha-1';
    store.saveFlag(FLAG, { status: STATUS.PR_OPEN, prNumber: 7, headSha });
    store.mergeMetrics(FLAG, {
      files: ['src/alpha.js'],
      baseline: { complexity: 5 },
      after: { complexity: 3 },
      verifiedSha: headSha,
    });
    github = {
      listCheckRuns: vi.fn(async (sha) => [completed(sha)]),
      getPullRequest: async () => ({ isOpen: true, headSha }),
      addLabels: vi.fn(async () => {}),
      mergePullRequest: vi.fn(async () => {}),
    };
    lessons = { record: vi.fn(async () => {}) };
    surgeon = {
      verifyPushed: vi.fn(() => null),
      repair: vi.fn(async () => {
        headSha = 'sha-2';
        store.mergeMetrics(FLAG, { verifiedSha: headSha });
        return null;
      }),
    };
  });

  afterEach(() => store.close());

  function judge(analyses, { mergePolicy = 'pr-ready' } = {}) {
    const answers = [...analyses];
    const sonar = { inspectPullRequest: async () => (answers.length > 1 ? answers.shift() : answers[0]) };
    const reconcile = async () => ({ next: NEXT.SONAR_GATE, flag: store.saveFlag(FLAG, { headSha }) });
    const config = { mergePolicy, sonarGateTimeoutMs: 100, sonarPollMs: 10 };
    const block = createBlocker({ store, github, lessons });
    const dependencies = { config, store, github, sonar, surgeon, reconcile, block, ...createClock() };
    return createGatekeeper(dependencies).judge(FLAG);
  }

  const FAILING = { ...PASSING_ANALYSIS, gate: 'ERROR', issueCount: 1, issues: ['src/alpha.js:2 js:S1 Fix it'] };

  it('labels a passing pull request for a human and does not merge it', async () => {
    expect(await judge([PASSING_ANALYSIS])).toBe(NEXT.SKIP);
    expect(store.getFlag(FLAG).status).toBe(STATUS.PR_READY);
    expect(github.addLabels.mock.calls).toEqual([[7, ['sonar-gate-passed', 'ready-for-human-merge']]]);
    expect(github.mergePullRequest).not.toHaveBeenCalled();
    expect(store.getMetrics(FLAG).sonar).toMatchObject({ gate: 'OK', headSha: 'sha-1' });
  });

  it('merges exactly the verified commit when auto-merge is on', async () => {
    await judge([PASSING_ANALYSIS], { mergePolicy: 'auto-merge' });
    expect(github.mergePullRequest.mock.calls).toEqual([[{ number: 7, headSha: 'sha-1' }]]);
    expect(store.getFlag(FLAG).status).toBe(STATUS.MERGED);
  });

  it('spends the retry before repairing, then judges the new commit and not the old one', async () => {
    surgeon.repair.mockImplementationOnce(async (flagId, failure) => {
      expect(store.getFlag(flagId).retryCount).toBe(1);
      expect(failure.details).toContain('src/alpha.js:2 js:S1 Fix it');
      headSha = 'sha-2';
      store.mergeMetrics(FLAG, { verifiedSha: headSha });
      return null;
    });
    await judge([FAILING, PASSING_ANALYSIS]);
    expect(github.listCheckRuns.mock.calls).toEqual([['sha-1'], ['sha-2']]);
    expect(store.getFlag(FLAG)).toMatchObject({ status: STATUS.PR_READY, headSha: 'sha-2' });
  });

  it('blocks, labels and remembers a flag that still fails after the retry', async () => {
    await judge([FAILING]);
    expect(surgeon.repair).toHaveBeenCalledTimes(1);
    expect(store.getFlag(FLAG)).toMatchObject({ status: STATUS.BLOCKED, retryCount: 1 });
    expect(github.addLabels.mock.calls).toEqual([[7, ['ghostflag-blocked']]]);
    expect(lessons.record).toHaveBeenCalledTimes(1);
  });

  it('blocks when Sonar never finishes the commit', async () => {
    github.listCheckRuns = async () => [completed('older')];
    await judge([PASSING_ANALYSIS]);
    expect(store.getFlag(FLAG).reason).toMatch(/^SONAR_GATE_TIMEOUT: no completed Sonar analysis of sha-1/);
    expect(surgeon.repair).not.toHaveBeenCalled();
  });

  it('verifies a commit it has no record of, and stops if that fails', async () => {
    store.mergeMetrics(FLAG, { verifiedSha: 'another' });
    surgeon.verifyPushed.mockReturnValue({ code: 'SURVIVING_TEST_FAILURE', details: ['x'], retryable: false });
    await judge([PASSING_ANALYSIS], { mergePolicy: 'auto-merge' });
    expect(store.getFlag(FLAG).status).toBe(STATUS.BLOCKED);
    expect(github.mergePullRequest).not.toHaveBeenCalled();
  });

  it('approves nothing when the pull request moved during the check', async () => {
    github.getPullRequest = async () => ({ isOpen: true, headSha: 'someone-else' });
    await expect(judge([PASSING_ANALYSIS])).rejects.toThrow(/changed while sha-1/);
    expect(github.addLabels).not.toHaveBeenCalled();
    expect(store.getFlag(FLAG).status).toBe(STATUS.PR_OPEN);
  });
});

describe('describePullRequest', () => {
  const metrics = { files: ['src/a.js'], winningValue: true, baseline: { complexity: 5 }, after: { complexity: 3 } };

  it('lists the manifest and the measured complexity, and warns about sibling pull requests', () => {
    const { body } = describePullRequest({ flagId: 'alpha', metrics, mergePolicy: 'pr-ready' });
    expect(body).toContain('- `src/a.js`');
    expect(body).toContain('5 before, 3 after (-2)');
    expect(body).toContain('rebase the others');
    expect(body.endsWith('GhostFlag-Flag: alpha')).toBe(true);
  });

  it('leaves the warning out for auto-merge', () => {
    expect(describePullRequest({ flagId: 'a', metrics, mergePolicy: 'auto-merge' }).body).not.toContain('rebase');
  });
});
