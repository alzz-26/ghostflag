import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createBlocker } from './agents/blocker.js';
import { createGatekeeper } from './agents/gatekeeper.js';
import { createSurgeon } from './agents/surgeon.js';
import { createCrew } from './crew/flag-workflow.js';
import { openSchedule } from './crew/schedule.js';
import { acquireLock } from './lock.js';
import { openLessons } from './memory/lessons.js';
import { createGit } from './repo/git.js';
import { createGitHub } from './repo/github.js';
import { createSonar } from './repo/sonar.js';
import { writeMorningReport } from './report.js';
import { createRunLog } from './run-log.js';
import { createTick, runNight } from './runner.js';
import { reconcileFlag } from './state/reconciler.js';
import { Store } from './state/store.js';
import { runTargetTests } from './worker/target-tests.js';
import { createTirionWorker } from './worker/tirion.js';

/** Where GhostFlag keeps its own files, below the directory it runs in. */
export function pathsIn(home) {
  const data = join(home, '.ghostflag');
  return {
    data,
    database: join(data, 'ghostflag.db'),
    schedule: join(data, 'omega-runs.db'),
    lessons: join(data, 'omega-memory.db'),
    sessions: join(data, 'subagent-sessions.json'),
    lock: join(home, '.ghostflag.lock'),
    runs: join(home, 'runs'),
  };
}

function connectServices(config, signal, paths) {
  return {
    git: createGit({ cwd: config.targetRepoPath, bin: config.gitBin }),
    github: createGitHub({ repository: config.githubRepository, token: config.githubToken }),
    sonar: createSonar({
      projectKey: config.sonarProjectKey,
      token: config.sonarToken,
      hostUrl: config.sonarHostUrl,
    }),
    worker: createTirionWorker({
      repoPath: config.targetRepoPath,
      sessionsPath: paths.sessions,
      command: config.tirionBin,
      timeoutMs: config.tirionTimeoutMs,
      passEnv: config.tirionPassEnv,
      signal,
    }),
  };
}

function assembleCrew({ config, store, lessons, services, sleep }) {
  const { git, github, sonar, worker } = services;
  const { baseBranch, mergePolicy, targetRepoPath: cwd, testTimeoutMs: timeoutMs } = config;
  const reconcile = (flagId) => reconcileFlag({ flagId, store, git, github, baseBranch, mergePolicy });
  const block = createBlocker({ store, github, lessons });
  const runTests = () => runTargetTests({ cwd, timeoutMs });
  const surgeon = createSurgeon({ config, store, git, worker, lessons, runTests, block });
  const gatekeeper = createGatekeeper({ config, store, github, sonar, surgeon, reconcile, block, sleep });
  return createCrew({ store, reconcile, surgeon, gatekeeper });
}

/** Opens GhostFlag's database for one action and closes it again. */
function withStore(paths, action) {
  mkdirSync(paths.data, { recursive: true });
  const store = new Store(paths.database);
  try {
    return action(store);
  } finally {
    store.close();
  }
}

export function rebuildReport(home) {
  const paths = pathsIn(home);
  withStore(paths, (store) => writeMorningReport(store, paths.runs));
}

async function work({ config, store, services, paths, signal, once }) {
  const sleep = (ms) => delay(ms, undefined, { signal });
  const lessons = await openLessons({ path: paths.lessons, repository: config.githubRepository });
  const crew = assembleCrew({ config, store, lessons, services, sleep });
  const writeReport = () => writeMorningReport(store, paths.runs);
  const tick = createTick({ config, store, git: services.git, crew, signal, writeReport });
  const schedule = await openSchedule({ path: paths.schedule, intervalMs: config.tickMs, tick });
  try {
    await services.worker.sweep();
    // Stopping the night wakes it from its sleep, which is not an error.
    const pause = (ms) => sleep(ms).catch(() => {});
    await runNight({ schedule, durationMs: once ? 0 : config.nightMs, signal, sleep: pause });
  } finally {
    schedule.close();
    lessons.close();
  }
}

/**
 * Runs one night shift: takes the lock, works until the night is over or `signal` stops it, and
 * leaves a morning report. `connect` is replaceable so that tests can stand in for the outside world.
 */
export async function runNightShift({ config, home, signal, once = false, print = () => {}, connect = connectServices }) {
  const paths = pathsIn(home);
  mkdirSync(paths.data, { recursive: true });
  const services = connect(config, signal, paths);
  const writeLog = createRunLog(paths.runs);
  const log = (message) => {
    writeLog(message);
    print(message);
  };
  const store = new Store(paths.database);
  try {
    const lock = acquireLock({ lockPath: paths.lock, store, log });
    try {
      store.mirrorEvents(log);
      const runId = store.startRun();
      await work({ config, store, services, paths, signal, once });
      store.finishRun(runId, signal.aborted ? 'stopped by a signal' : null);
      writeMorningReport(store, paths.runs);
    } finally {
      lock.release();
    }
  } finally {
    store.close();
    await services.worker.close();
  }
}
