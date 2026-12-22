import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { openSchedule } from '../src/crew/schedule.js';
import { pathsIn, rebuildReport, runNightShift } from '../src/night-shift.js';
import { runNight } from '../src/runner.js';
import { STATUS, Store } from '../src/state/store.js';
import { PASSING_ANALYSIS, cleanFlag, createFakeGitHub, createShop, flagDefinition } from './helpers/shop.js';
import { createTempDir } from './helpers/target-repo.js';

describe('a night shift', () => {
  let home;
  let repo;
  let github;
  let prompts;
  let sabotage;

  beforeEach(() => {
    home = createTempDir();
    const ids = ['alpha', 'legacy', 'refused'];
    repo = createShop(ids, [
      flagDefinition('alpha'),
      flagDefinition('legacy'),
      flagDefinition('refused', { type: 'kill-switch' }),
    ]);
    github = createFakeGitHub(repo.git);
    prompts = [];
    sabotage = () => {};
  });

  afterEach(() => {
    repo.remove();
    home.remove();
  });

  /** Git, npm, SQLite and Omega are real. GitHub, Sonar and Tirion are stand-ins. */
  const connect = () => ({
    git: repo.git,
    github,
    sonar: { inspectPullRequest: async () => PASSING_ANALYSIS },
    worker: {
      async run(prompt) {
        const id = /feature flag (\S+)/.exec(prompt)[1];
        prompts.push(id);
        sabotage(id);
        cleanFlag(repo.cwd, id);
        return { ok: true, detail: '' };
      },
      sweep: async () => {},
      close: async () => {},
    },
  });

  function shift() {
    const config = loadConfig({ TARGET_REPO_PATH: repo.cwd, GITHUB_REPOSITORY: 'acme/shop' });
    return runNightShift({ config, home: home.path, signal: new AbortController().signal, once: true, connect });
  }

  function inspectStore(read) {
    const store = new Store(pathsIn(home.path).database);
    try {
      return read(store);
    } finally {
      store.close();
    }
  }

  const statuses = () => inspectStore((store) => store.listFlags().map(({ id, status }) => `${id} ${status}`));
  const eventTypes = () => inspectStore((store) => store.listEvents().map(({ type }) => type));
  const readRuns = (file) => readFileSync(join(home.path, 'runs', file), 'utf8');

  it('ships, blocks and refuses, then writes the log and both reports', async () => {
    await shift();
    expect(statuses()).toEqual(['alpha PR_READY', 'legacy BLOCKED', 'refused REFUSED']);
    expect(prompts).toEqual(['alpha', 'legacy']);
    expect(github.pulls).toHaveLength(1);
    expect(github.pulls[0].body).toContain('- `src/alpha.js`');
    expect(github.labels).toEqual([[1, 'sonar-gate-passed', 'ready-for-human-merge']]);

    const [log] = readdirSync(join(home.path, 'runs')).filter((file) => /^night-shift-\d{4}-\d\d-\d\d\.log$/.test(file));
    expect(readRuns(log)).toMatch(/^\[\S+Z\] TICK_STARTED/m);
    expect(readRuns('morning-report.md')).toContain('SURVIVING_TEST_FAILURE: tests/contract.test.js');
    expect(readRuns('morning-report.html')).toContain('<td>alpha</td>');
    expect(repo.git.currentBranch()).toBe('main');
    expect(existsSync(pathsIn(home.path).lock)).toBe(false);
  });

  it('does no finished work again on the next night', async () => {
    await shift();
    await shift();
    expect(prompts).toEqual(['alpha', 'legacy']);
    expect(github.pulls).toHaveLength(1);
  });

  it('resumes after an error in the gate without running Tirion again', async () => {
    const { listCheckRuns } = github;
    github.listCheckRuns = async () => {
      throw new Error('GitHub is down');
    };
    await shift();
    expect(statuses()).toContain('alpha PR_OPEN');
    github.listCheckRuns = listCheckRuns;
    await shift();
    expect(statuses()).toContain('alpha PR_READY');
    expect(prompts).toEqual(['alpha', 'legacy']);
    expect(readRuns('morning-report.md')).toContain('completed steps skipped: reconciler, surgeon');
  });

  it('recovers from a killed process: stale lock, dirty worktree and interrupted surgery', async () => {
    // The state a killed process leaves behind while Tirion is editing the first flag.
    sabotage = () => {
      throw new Error('killed');
    };
    await shift();
    repo.raw('checkout', '--quiet', '-B', 'ghostflag/alpha', 'origin/main');
    repo.write({ 'src/alpha.js': 'half-finished\n' });
    const { pid } = spawnSync(process.execPath, ['--eval', '']);
    inspectStore((store) => store.startRun(pid));
    writeFileSync(pathsIn(home.path).lock, JSON.stringify({ pid, startedAt: new Date().toISOString() }));

    sabotage = () => {};
    await shift();
    expect(statuses()).toEqual(['alpha PR_READY', 'legacy BLOCKED', 'refused REFUSED']);
    expect(eventTypes()).toEqual(expect.arrayContaining(['LOCK_RECOVERED', 'RESUMED', 'WORKTREE_RESET']));
    expect(inspectStore((store) => store.listRuns().map(({ status }) => status))).toEqual([
      'FINISHED',
      'CRASHED',
      'FINISHED',
    ]);
  });

  it('pushes a finished commit after a crash instead of running Tirion again', async () => {
    sabotage = () => {
      throw new Error('killed');
    };
    await shift();
    repo.raw('checkout', '--quiet', '-B', 'ghostflag/alpha', 'origin/main');
    cleanFlag(repo.cwd, 'alpha');
    const definitions = JSON.parse(readFileSync(join(repo.cwd, 'flags.json'), 'utf8'));
    writeFileSync(join(repo.cwd, 'flags.json'), `${JSON.stringify(definitions.slice(1), null, 2)}\n`);
    repo.commit('remove\n\nGhostFlag-Flag: alpha');
    prompts = [];

    sabotage = () => {};
    await shift();
    expect(prompts).toEqual(['legacy']);
    expect(statuses()).toContain('alpha PR_READY');
    expect(eventTypes()).toContain('SURGERY_SKIPPED');
  });

  it('leaves uncommitted work of a person alone and reports why nothing was done', async () => {
    repo.write({ 'src/alpha.js': 'work in progress\n' });
    await shift();
    expect(readFileSync(join(repo.cwd, 'src/alpha.js'), 'utf8')).toBe('work in progress\n');
    expect(prompts).toEqual([]);
    expect(readRuns('morning-report.md')).toContain('uncommitted changes on "main"');
  });

  it('rebuilds the report from the database alone', async () => {
    await shift();
    const report = readRuns('morning-report.md');
    writeFileSync(join(home.path, 'runs', 'morning-report.md'), '');
    rebuildReport(home.path);
    expect(readRuns('morning-report.md')).toBe(report);
  });
});

describe('the schedule', () => {
  let temp;
  beforeEach(() => {
    temp = createTempDir();
  });
  afterEach(() => temp.remove());

  it('ticks at once and then every interval for the whole night, on Omega durable runs', async () => {
    let time = Date.parse('2026-12-23T00:00:00Z');
    const ticks = [];
    const now = () => time;
    const schedule = await openSchedule({
      path: join(temp.path, 'runs.db'),
      intervalMs: 15 * 60_000,
      now: () => new Date(time),
      tick: async () => ticks.push(time),
    });
    const sleep = async (ms) => {
      time += ms;
    };
    await runNight({ schedule, durationMs: 6 * 3_600_000, signal: new AbortController().signal, sleep, now });
    schedule.close();
    expect(ticks).toHaveLength(24);
    expect(ticks[1] - ticks[0]).toBe(15 * 60_000);
  });

  it('stops between ticks when the night is cancelled', async () => {
    const controller = new AbortController();
    let drains = 0;
    const schedule = {
      drain: async () => {
        drains += 1;
      },
      msUntilDue: () => 10,
    };
    const sleep = async () => controller.abort();
    await runNight({ schedule, durationMs: 1000, signal: controller.signal, sleep });
    expect(drains).toBe(1);
  });
});
