import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LockHeldError, acquireLock, inspectOwner } from '../src/lock.js';
import { parsePosixProcess, parseWindowsProcess } from '../src/process-probe.js';
import { createRunLog } from '../src/run-log.js';
import { Store } from '../src/state/store.js';
import { createTempDir } from './helpers/target-repo.js';

let temp;
let store;
let lockPath;

beforeEach(() => {
  temp = createTempDir();
  store = new Store(join(temp.path, 'test.db'));
  lockPath = join(temp.path, '.ghostflag.lock');
});

afterEach(() => {
  store.close();
  temp.remove();
});

const acquire = (options) =>
  acquireLock({ lockPath, store, log: createRunLog(join(temp.path, 'runs')), commandHint: 'ghostflag test', ...options });
const writeLock = (lock) => writeFileSync(lockPath, typeof lock === 'string' ? lock : JSON.stringify(lock));
const readLock = () => JSON.parse(readFileSync(lockPath, 'utf8'));
const readRunLog = () => {
  const directory = join(temp.path, 'runs');
  return readdirSync(directory).map((file) => readFileSync(join(directory, file), 'utf8')).join('');
};

describe('acquireLock', () => {
  it('writes pid, startedAt and commandHint, and removes the file on release', () => {
    const lock = acquire();
    expect(Object.keys(readLock())).toEqual(['pid', 'startedAt', 'commandHint']);
    expect(readLock()).toMatchObject({ pid: process.pid, commandHint: 'ghostflag test' });
    expect(lock.recovered).toBeNull();
    lock.release();
    expect(existsSync(lockPath)).toBe(false);
  });

  it('does not release a lock that now belongs to another process', () => {
    const lock = acquire();
    writeLock({ pid: 1, startedAt: new Date().toISOString(), commandHint: 'other' });
    lock.release();
    expect(existsSync(lockPath)).toBe(true);
  });

  it('refuses while the real owner is alive', () => {
    acquire();
    expect(() => acquire()).toThrow(LockHeldError);
    expect(store.listEvents()).toEqual([]);
  });

  it('takes over from a real dead process and records it in SQLite and runs/', () => {
    const { pid } = spawnSync(process.execPath, ['-e', '']);
    store.startRun(pid);
    writeLock({ pid, startedAt: new Date().toISOString(), commandHint: 'ghostflag' });

    const message = `stale lock recovered (dead PID ${pid})`;
    expect(acquire().recovered).toBe(message);
    expect(readLock().pid).toBe(process.pid);
    expect(store.listEvents()).toMatchObject([{ type: 'LOCK_RECOVERED', message }]);
    expect(store.listRuns()).toMatchObject([{ pid, status: 'CRASHED', note: message }]);
    expect(readRunLog()).toContain(message);
  });

  it('takes over when a real live Node process reused the PID after the lock was written', () => {
    writeLock({ pid: process.pid, startedAt: '2020-01-01T00:00:00.000Z', commandHint: 'ghostflag' });
    expect(acquire().recovered).toMatch(/^stale lock recovered \(dead PID \d+, since reused by node/i);
    expect(store.listRuns()).toMatchObject([{ pid: process.pid, status: 'CRASHED' }]);
  });

  it('recovers an old unreadable lock but leaves a fresh one alone', () => {
    writeLock('{"pid":');
    expect(() => acquire()).toThrow(/still being written/);
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(lockPath, longAgo, longAgo);
    expect(acquire().recovered).toMatch(/unreadable lock file/);
  });

  it('gives way when another process replaces the stale lock during the takeover', () => {
    writeLock({ pid: 4242, startedAt: '2026-01-01T00:00:00.000Z', commandHint: 'ghostflag' });
    const winner = { pid: 5151, startedAt: '2026-01-02T00:00:00.000Z', commandHint: 'ghostflag' };
    const isAlive = () => {
      writeLock(winner);
      return false;
    };
    expect(() => acquire({ probe: { isAlive } })).toThrow(/recovered the stale lock first/);
    expect(readLock()).toEqual(winner);
  });
});

describe('inspectOwner', () => {
  const lock = { pid: 4242, startedAt: '2026-12-22T02:00:00.000Z', commandHint: 'ghostflag' };
  const lockedAt = Date.parse(lock.startedAt);
  const inspect = (owner) => inspectOwner(lock, { isAlive: () => true, describe: () => owner });

  it.each([
    ['a node process older than the lock', { name: 'node.exe', commandLine: '', startedAtMs: lockedAt - 1_000 }, true],
    ['a node process of unknown age', { name: 'node', commandLine: '', startedAtMs: null }, true],
    ['a renamed GhostFlag binary', { name: 'app.exe', commandLine: 'app.exe ghostflag', startedAtMs: lockedAt }, true],
    ['a node process newer than the lock', { name: 'node.exe', commandLine: '', startedAtMs: lockedAt + 60_000 }, false],
    ['an unrelated program', { name: 'chrome.exe', commandLine: 'chrome.exe', startedAtMs: lockedAt - 1_000 }, false],
    ['a process that just exited', null, false],
  ])('judges %s', (_, owner, held) => {
    expect(inspect(owner).held).toBe(held);
  });

  it('keeps the lock held when the operating system cannot identify the process', () => {
    const describeProcess = () => {
      throw new Error('access denied');
    };
    expect(inspectOwner(lock, { isAlive: () => true, describe: describeProcess })).toMatchObject({ held: true });
  });
});

describe('process descriptions', () => {
  it('parses PowerShell output', () => {
    const stdout = '{"Name":"node.exe","CommandLine":null,"StartedAt":"2026-12-22T02:00:00.0000000Z"}';
    expect(parseWindowsProcess(stdout)).toEqual({
      name: 'node.exe',
      commandLine: '',
      startedAtMs: Date.UTC(2026, 11, 22, 2),
    });
    expect(parseWindowsProcess('\r\n')).toBeNull();
  });

  it('parses ps output', () => {
    expect(parsePosixProcess('Tue Dec 22 02:00:00 2026 /usr/bin/node src/main.js\n')).toEqual({
      name: 'node',
      commandLine: '/usr/bin/node src/main.js',
      startedAtMs: Date.UTC(2026, 11, 22, 2),
    });
    expect(parsePosixProcess('')).toBeNull();
  });
});
