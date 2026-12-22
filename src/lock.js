import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { systemProbe } from './process-probe.js';

// Process start times and lock timestamps come from different clocks; allow a little skew.
const START_TOLERANCE_MS = 2_000;
// A lock this young that cannot be parsed may still be in the middle of being written.
const WRITE_GRACE_MS = 5_000;

export class LockHeldError extends Error {
  constructor(detail) {
    super(`GhostFlag is already running: ${detail}`);
    this.name = 'LockHeldError';
  }
}

function ignoreCode(code, action) {
  try {
    return action();
  } catch (error) {
    if (error.code === code) return null;
    throw error;
  }
}

const readIfPresent = (path) => ignoreCode('ENOENT', () => readFileSync(path, 'utf8'));

function parseLock(raw) {
  try {
    const lock = JSON.parse(raw);
    return Number.isInteger(lock?.pid) && lock.pid > 0 ? lock : null;
  } catch {
    return null;
  }
}

function tryCreate(lockPath, contents) {
  return ignoreCode('EEXIST', () => {
    writeFileSync(lockPath, contents, { flag: 'wx' });
    return true;
  }) === true;
}

function looksLikeGhostFlag({ name, commandLine }) {
  return /^node(?:\.exe)?$/i.test(name) || /ghostflag/i.test(commandLine);
}

function startedAfterLock({ startedAtMs }, lock) {
  // The owner must have started before it wrote the lock, so a later start means the PID was reused.
  return startedAtMs !== null && startedAtMs > Date.parse(lock.startedAt) + START_TOLERANCE_MS;
}

/** Decides whether the process named in a lock still owns it. When unsure, the lock counts as held. */
export function inspectOwner(lock, probe = systemProbe) {
  const { pid } = lock;
  if (!probe.isAlive(pid)) return { held: false, detail: `dead PID ${pid}` };

  let owner;
  try {
    owner = probe.describe(pid);
  } catch (error) {
    return { held: true, detail: `PID ${pid} is alive but could not be identified (${error.message})` };
  }
  if (owner === null) return { held: false, detail: `dead PID ${pid}` };
  if (!looksLikeGhostFlag(owner) || startedAfterLock(owner, lock)) {
    return { held: false, detail: `dead PID ${pid}, since reused by ${owner.name}` };
  }
  return { held: true, detail: `PID ${pid} (${lock.commandHint}) since ${lock.startedAt}` };
}

function inspectUnreadable(lockPath) {
  const stats = ignoreCode('ENOENT', () => statSync(lockPath));
  const isFresh = stats !== null && Date.now() - stats.mtimeMs < WRITE_GRACE_MS;
  return isFresh
    ? { held: true, detail: 'its lock file is still being written' }
    : { held: false, detail: 'dead PID unknown, unreadable lock file' };
}

/** Moves the stale lock aside first, so that two processes recovering at once cannot both win. */
function removeStale(lockPath, staleContents, pid) {
  const aside = `${lockPath}.${pid}`;
  ignoreCode('ENOENT', () => renameSync(lockPath, aside));
  const moved = readIfPresent(aside);
  if (moved !== null && moved !== staleContents) {
    renameSync(aside, lockPath);
    throw new LockHeldError('another process recovered the stale lock first');
  }
  rmSync(aside, { force: true });
}

/** Returns why the existing lock was stale, or null if it vanished. Throws when it is held. */
function clearStaleLock(lockPath, pid, probe) {
  const raw = readIfPresent(lockPath);
  if (raw === null) return null;
  const lock = parseLock(raw);
  const { held, detail } = lock ? inspectOwner(lock, probe) : inspectUnreadable(lockPath);
  if (held) throw new LockHeldError(detail);
  removeStale(lockPath, raw, pid);
  return { detail, deadPid: lock?.pid ?? null };
}

function reportRecovery(recovery, store, log) {
  const message = `stale lock recovered (${recovery.detail})`;
  store.recordRecovery({ deadPid: recovery.deadPid, message });
  log(message);
  return message;
}

/**
 * Takes the single-instance lock, recovering it when its owner is gone.
 * @returns {{ lock: object, recovered: string | null, release: () => void }}
 */
export function acquireLock({
  lockPath,
  store,
  log,
  commandHint = `ghostflag ${process.argv.slice(1, 2).join('')}`.trim(),
  pid = process.pid,
  now = () => new Date(),
  probe = systemProbe,
}) {
  const lock = { pid, startedAt: now().toISOString(), commandHint };
  const contents = `${JSON.stringify(lock)}\n`;

  let recovery = null;
  if (!tryCreate(lockPath, contents)) {
    recovery = clearStaleLock(lockPath, pid, probe);
    if (!tryCreate(lockPath, contents)) {
      throw new LockHeldError('another process took the lock first');
    }
  }

  return {
    lock,
    recovered: recovery && reportRecovery(recovery, store, log),
    release() {
      if (readIfPresent(lockPath) === contents) rmSync(lockPath, { force: true });
    },
  };
}
