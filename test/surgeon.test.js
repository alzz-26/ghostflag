import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBlocker } from '../src/agents/blocker.js';
import { createSurgeon, judgeTests } from '../src/agents/surgeon.js';
import { NEXT } from '../src/state/reconciler.js';
import { STATUS, Store } from '../src/state/store.js';
import { cleanFlag, createFakeGitHub, createShop, flagDefinition, readFile } from './helpers/shop.js';

const PASSED = { passed: true, failedFiles: [], tail: '' };

let repo;
let store;
let lessons;
let prompts;

afterEach(() => {
  store?.close();
  repo?.remove();
  store = null;
  repo = null;
});

function setup(shop = createShop(['alpha', 'beta'])) {
  repo = shop;
  store = new Store(':memory:');
  store.saveFlag('alpha', { status: STATUS.IN_SURGERY });
  lessons = { recorded: [], record: async (lesson) => lessons.recorded.push(lesson), recall: async () => ['an old lesson'] };
  prompts = [];
}

/** Each edit stands for one Tirion run. The last one repeats. */
function createTestSurgeon(edits, { testResults = [PASSED] } = {}) {
  const worker = {
    async run(prompt) {
      prompts.push(prompt);
      const edit = edits[Math.min(prompts.length, edits.length) - 1];
      return edit() ?? { ok: true, detail: '' };
    },
  };
  const results = [...testResults];
  return createSurgeon({
    config: { targetRepoPath: repo.cwd, baseBranch: 'main', accessors: ['isEnabled'] },
    store,
    git: repo.git,
    worker,
    lessons,
    runTests: () => (results.length > 1 ? results.shift() : results[0]),
    block: createBlocker({ store, github: createFakeGitHub(repo.git), lessons }),
  });
}

const operate = (edits, options) => createTestSurgeon(edits, options).operate('alpha');

/** Pushes a commit to the remote main branch, as if a person had merged something. */
function moveMain(file, text) {
  const original = readFile(repo, file);
  repo.write({ [file]: text });
  const blob = repo.raw('hash-object', '-w', file);
  repo.write({ [file]: original });
  repo.raw('read-tree', 'origin/main');
  repo.raw('update-index', '--cacheinfo', `100644,${blob},${file}`);
  const moved = repo.raw('commit-tree', repo.raw('write-tree'), '-p', 'origin/main', '-m', 'someone else');
  repo.raw('reset', '--quiet');
  repo.raw('push', '--quiet', 'origin', `${moved}:refs/heads/main`);
}

const clean = () => cleanFlag(repo.cwd, 'alpha');
const flag = () => store.getFlag('alpha');

describe('a clean removal', () => {
  beforeEach(() => setup());

  it('removes the registry entry in Node, commits with the trailer and measures the result', async () => {
    expect(await operate([clean])).toBe(NEXT.SONAR_GATE);
    expect(JSON.parse(readFile(repo, 'flags.json')).map(({ id }) => id)).toEqual(['beta']);
    expect(readFile(repo, 'flags.json')).toBe(`${JSON.stringify([flagDefinition('beta')], null, 2)}\n`);
    expect(repo.raw('log', '-1', '--format=%(trailers:key=GhostFlag-Flag,valueonly)')).toBe('alpha');
    expect(repo.git.currentBranch()).toBe('ghostflag/alpha');
    const metrics = store.getMetrics('alpha');
    expect(metrics.verifiedSha).toBe(repo.git.headSha());
    expect(metrics.after.complexity).toBeLessThan(metrics.baseline.complexity);
  });

  it('gives Tirion the winning value, the allowed files and earlier lessons', async () => {
    await operate([clean]);
    expect(prompts[0]).toMatch(/permanently true/);
    expect(prompts[0]).toMatch(/- src\/alpha\.js\n\s+- tests\/alpha\.test\.js/);
    expect(prompts[0]).toContain('an old lesson');
  });

  it('takes back a commit that Tirion made itself', async () => {
    const before = repo.raw('rev-list', '--count', 'origin/main');
    await operate([
      () => {
        clean();
        repo.commit('made by Tirion');
      },
    ]);
    expect(repo.raw('rev-list', '--count', 'HEAD')).toBe(String(Number(before) + 1));
    expect(repo.raw('log', '-1', '--format=%s')).toBe('chore(flags): remove stale flag alpha');
  });

  it('rebases onto a base branch that moved during the surgery', async () => {
    const result = await operate([
      () => {
        clean();
        moveMain('src/beta.js', 'export const beta = 1;\n');
      },
    ]);
    expect(result).toBe(NEXT.SONAR_GATE);
    expect(repo.git.containsBase('main')).toBe(true);
    expect(store.listEvents().map(({ type }) => type)).toContain('REBASED');
    expect(store.getMetrics('alpha').verifiedSha).toBe(repo.git.headSha());
  });

  it('starts over from the new base when the change no longer applies to it', async () => {
    let runs = 0;
    const result = await operate([
      () => {
        clean();
        runs += 1;
        // The same lines of flags.json change on main, as after merging a sibling pull request.
        if (runs === 1) moveMain('flags.json', `${JSON.stringify([flagDefinition('alpha')], null, 2)}\n`);
      },
    ]);
    expect(result).toBe(NEXT.SONAR_GATE);
    expect(runs).toBe(2);
    expect(JSON.parse(readFile(repo, 'flags.json'))).toEqual([]);
    expect(store.listEvents().find(({ type }) => type === 'RETRY').message).toMatch(/^REBASE_CONFLICT/);
  });
});

describe('work on a pushed branch', () => {
  const FAILURE = { code: 'SONAR_GATE_FAILED', details: ['src/alpha.js:1 js:S1 Fix it'], retryable: true };

  beforeEach(async () => {
    setup();
    await operate([clean]);
    repo.git.push('ghostflag/alpha');
    repo.git.checkout('main');
    prompts = [];
  });

  it('repairs what the gate reported in a second commit on top of the first', async () => {
    const pushed = store.getMetrics('alpha').verifiedSha;
    const fix = () => repo.write({ 'src/alpha.js': "export const alpha = () => 'new';\n" });
    expect(await createTestSurgeon([fix]).repair('alpha', FAILURE)).toBeNull();
    expect(prompts[0]).toContain('src/alpha.js:1 js:S1 Fix it');
    expect(repo.raw('rev-parse', 'HEAD^')).toBe(pushed);
    expect(store.getMetrics('alpha').verifiedSha).toBe(repo.git.headSha());
  });

  it('rejects a repair that leaves the manifest or changes nothing', async () => {
    const stray = () => repo.write({ 'src/beta.js': 'broken\n' });
    expect(await createTestSurgeon([stray]).repair('alpha', FAILURE)).toMatchObject({ code: 'DIFF_SCOPE_VIOLATION' });
    expect(await createTestSurgeon([() => undefined]).repair('alpha', FAILURE)).toBe(FAILURE);
  });

  it('verifies a pushed commit from scratch', () => {
    const { verifiedSha } = store.getMetrics('alpha');
    store.mergeMetrics('alpha', { verifiedSha: null });
    expect(createTestSurgeon([]).verifyPushed('alpha')).toBeNull();
    expect(store.getMetrics('alpha').verifiedSha).toBe(verifiedSha);
  });
});

describe('an interrupted rebase', () => {
  it('is undone on a GhostFlag branch and left alone on any other', () => {
    setup();
    const interrupt = (branch) => {
      repo.raw('checkout', '--quiet', '-B', branch, 'origin/main');
      repo.write({ 'src/alpha.js': `${branch}\n` });
      repo.commit('ours');
      repo.raw('branch', '--force', 'other', 'origin/main');
      moveMain('src/alpha.js', `main while on ${branch}\n`);
      repo.git.fetch();
      expect(() => repo.raw('rebase', 'origin/main')).toThrow();
    };
    interrupt('ghostflag/alpha');
    expect(repo.git.abortInterruptedRebase('ghostflag/')).toBe(true);
    expect(repo.git.currentBranch()).toBe('ghostflag/alpha');
    expect(repo.git.abortInterruptedRebase('ghostflag/')).toBe(false);
    interrupt('feature');
    expect(repo.git.abortInterruptedRebase('ghostflag/')).toBe(false);
  });
});

describe('diff-scope rejection', () => {
  beforeEach(() => setup());

  it.each([
    ['an edit outside the manifest', { 'src/beta.js': 'broken\n' }, /OUT_OF_SCOPE_FILE: src\/beta\.js/],
    ['a new file', { 'notes.txt': 'hello\n' }, /OUT_OF_SCOPE_FILE: notes\.txt/],
    ['a flags.json edit', { 'flags.json': '[]\n' }, /REGISTRY_EDITED/],
    ['a leftover lookup', { 'src/alpha.js': "isEnabled('alpha');\n" }, /FLAG_STILL_REFERENCED: src\/alpha\.js:1/],
    ['a syntax error', { 'src/alpha.js': 'let = ;\n' }, /UNPARSEABLE_FILE: src\/alpha\.js/],
    ['a deleted surviving test', { 'tests/alpha.test.js': '' }, /TEST_REWRITTEN.*'is new'/],
  ])('blocks %s after one retry, and ships nothing', async (_, files, reason) => {
    const misbehave = () => {
      clean();
      repo.write(files);
    };
    expect(await operate([misbehave])).toBe(NEXT.SKIP);
    expect(flag()).toMatchObject({ status: STATUS.BLOCKED, retryCount: 1, prNumber: null });
    expect(flag().reason).toMatch(reason);
    expect(prompts).toHaveLength(2);
    expect(repo.git.hasFlagCommit('ghostflag/alpha', 'main', 'alpha')).toBe(false);
    expect(repo.git.isDirty()).toBe(false);
    expect(lessons.recorded).toMatchObject([{ flagId: 'alpha', code: 'DIFF_SCOPE_VIOLATION' }]);
  });

  it('undoes the rejected attempt and passes the exact errors to the second one', async () => {
    const misbehave = () => {
      clean();
      repo.write({ 'src/beta.js': 'broken\n' });
    };
    expect(await operate([misbehave, clean])).toBe(NEXT.SONAR_GATE);
    expect(prompts[1]).toContain('src/beta.js is not in the Flag Manifest');
    expect(readFile(repo, 'src/beta.js')).toContain('isEnabled');
    expect(flag().retryCount).toBe(1);
  });

  it('does not retry when an earlier process already spent the retry', async () => {
    store.takeRetry('alpha');
    expect(await operate([() => repo.write({ 'src/beta.js': 'broken\n' })])).toBe(NEXT.SKIP);
    expect(prompts).toHaveLength(1);
  });
});

describe('other endings', () => {
  it('blocks at once when a test outside the manifest fails, without asking Tirion to fix it', async () => {
    setup();
    const failing = { passed: false, failedFiles: ['tests/contract.test.js'], tail: '' };
    expect(await operate([clean], { testResults: [failing] })).toBe(NEXT.SKIP);
    expect(flag()).toMatchObject({ status: STATUS.BLOCKED, retryCount: 0 });
    expect(flag().reason).toBe('SURVIVING_TEST_FAILURE: tests/contract.test.js fails without the flag');
    expect(prompts).toHaveLength(1);
  });

  it('retries when Tirion runs out of time, then blocks', async () => {
    setup();
    expect(await operate([() => ({ ok: false, timedOut: true, detail: 'exit code 143' })])).toBe(NEXT.SKIP);
    expect(flag().reason).toBe('WORKER_FAILED: exit code 143');
    expect(prompts).toHaveLength(2);
  });

  it('judges the edits and not the exit code when Tirion reports an error after editing', async () => {
    setup();
    const fail = () => {
      clean();
      return { ok: false, timedOut: false, detail: 'a test still fails' };
    };
    const failing = { passed: false, failedFiles: ['tests/contract.test.js'], tail: '' };
    expect(await operate([fail], { testResults: [failing] })).toBe(NEXT.SKIP);
    expect(flag()).toMatchObject({ retryCount: 0, reason: expect.stringMatching(/^SURVIVING_TEST_FAILURE/) });
  });

  it('does not hold it against the flag when Tirion fails before its first edit', async () => {
    setup();
    const fail = () => ({ ok: false, timedOut: false, detail: 'no provider is configured' });
    await expect(operate([fail])).rejects.toThrow(/could not run: no provider/);
    expect(flag()).toMatchObject({ status: STATUS.IN_SURGERY, retryCount: 0 });
  });

  it('blocks a flag whose winning value contradicts its rollout', async () => {
    setup(createShop(['alpha'], [flagDefinition('alpha', { winningValue: false })]));
    expect(await operate([clean])).toBe(NEXT.SKIP);
    expect(flag().reason).toMatch(/^WINNING_VALUE_CONFLICT/);
    expect(prompts).toEqual([]);
  });

  it('refuses a flag that no longer passes the rules on the newest base branch', async () => {
    setup(createShop(['alpha'], [flagDefinition('alpha', { type: 'ops' })]));
    expect(await operate([clean])).toBe(NEXT.SKIP);
    expect(flag()).toMatchObject({ status: STATUS.REFUSED, reason: expect.stringMatching(/^R1/) });
  });
});

describe('judgeTests', () => {
  it('retries failures inside the manifest and blocks a run it cannot read', () => {
    const inside = { passed: false, failedFiles: ['tests/a.test.js'], tail: 'expected 1' };
    expect(judgeTests(inside, ['tests/a.test.js'])).toMatchObject({ code: 'TEST_FAILURE', retryable: true });
    const unknown = { passed: false, failedFiles: [], tail: 'npm ERR!' };
    expect(judgeTests(unknown, [])).toMatchObject({ code: 'TEST_RUN_FAILED', retryable: false });
  });
});
