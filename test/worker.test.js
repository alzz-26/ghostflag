import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openLessons } from '../src/memory/lessons.js';
import { parseFailedFiles } from '../src/worker/target-tests.js';
import { WorkerUnavailableError, createTirionWorker } from '../src/worker/tirion.js';
import { createTempDir } from './helpers/target-repo.js';

let temp;
beforeEach(() => {
  temp = createTempDir();
});
afterEach(() => temp.remove());

describe('createTirionWorker', () => {
  /** Runs a real Node process under Omega's supervisor in place of Tirion. */
  async function runScript(script, options = {}) {
    const worker = createTirionWorker({
      repoPath: temp.path,
      sessionsPath: join(temp.path, 'sessions.json'),
      command: process.execPath,
      args: ['--eval', script],
      timeoutMs: 30_000,
      ...options,
    });
    try {
      return await worker.run('remove the flag');
    } finally {
      await worker.close();
    }
  }

  it('sends the task on stdin and keeps credentials away from the worker', async () => {
    const script = `
      const task = require('node:fs').readFileSync(0, 'utf8');
      const { GITHUB_TOKEN, MODEL_KEY, TIRION_HOME, TIRION_PASS_ENV } = process.env;
      console.log(JSON.stringify({ task, GITHUB_TOKEN, MODEL_KEY, TIRION_HOME, TIRION_PASS_ENV }));`;
    const env = { GITHUB_TOKEN: 'secret', MODEL_KEY: 'allowed', TIRION_HOME: 'settings', TIRION_PASS_ENV: 'MODEL_KEY' };
    const { ok, detail } = await runScript(script, { env, passEnv: ['MODEL_KEY'] });
    expect(ok).toBe(true);
    expect(detail).toContain('{"task":"remove the flag","MODEL_KEY":"allowed","TIRION_HOME":"settings"}');
  });

  it('reports a failed run with its output', async () => {
    const script = "console.error('warning: hm\\nerror: no idea\\n  next: try again'); process.exitCode = 1;";
    const detail = 'Tirion failed with exit code 1: error: no idea';
    expect(await runScript(script)).toEqual({ ok: false, timedOut: false, detail });
  });

  it('tells an unreachable provider and a stopped night apart from a failed run', async () => {
    await expect(runScript('process.exitCode = 75;')).rejects.toThrow(WorkerUnavailableError);
    await expect(runScript('setInterval(() => {}, 1000)', { signal: AbortSignal.timeout(500) })).rejects.toThrow(
      /night shift was stopped/,
    );
  });

  it('does not blame the flag when Tirion is not installed', async () => {
    await expect(runScript('', { command: 'ghostflag-no-such-program' })).rejects.toThrow(WorkerUnavailableError);
  });
});

describe('parseFailedFiles', () => {
  it('reads Vitest and Jest output and ignores stack traces', () => {
    const output = [
      ' FAIL  tests/b.test.js > group > case',
      ' FAIL  tests/b.test.js > group > other case',
      ' FAIL  |unit| tests/a.test.ts > case',
      'FAIL tests\\c.test.jsx',
      ' ❯ src/service.js:12:3',
    ].join('\n');
    expect(parseFailedFiles(output)).toEqual(['tests/a.test.ts', 'tests/b.test.js', 'tests/c.test.jsx']);
  });
});

describe('openLessons', () => {
  it('remembers a blocked flag once, across restarts', async () => {
    const open = () => openLessons({ path: join(temp.path, 'memory.db'), repository: 'acme/shop' });
    const lesson = { flagId: 'alpha', code: 'SURVIVING_TEST_FAILURE', details: ['tests/contract.test.js fails'] };
    const first = await open();
    await first.record(lesson);
    first.close();
    const second = await open();
    await second.record(lesson);
    expect(await second.recall()).toEqual([
      'Remove alpha: blocked with SURVIVING_TEST_FAILURE: tests/contract.test.js fails',
    ]);
    second.close();
  });
});
