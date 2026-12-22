import { DatabaseSync } from 'node:sqlite';

export const STATUS = Object.freeze({
  QUEUED: 'QUEUED',
  IN_SURGERY: 'IN_SURGERY',
  PUSHED: 'PUSHED',
  PR_OPEN: 'PR_OPEN',
  MERGED: 'MERGED',
  PR_READY: 'PR_READY',
  BLOCKED: 'BLOCKED',
  REFUSED: 'REFUSED',
});

export const TERMINAL_STATUSES = new Set([
  STATUS.MERGED,
  STATUS.PR_READY,
  STATUS.BLOCKED,
  STATUS.REFUSED,
]);

// A new scan may replace these verdicts. Anything further along belongs to the reconciler.
const RECLASSIFIABLE = new Set([STATUS.QUEUED, STATUS.REFUSED]);

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS flags (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    retryCount INTEGER NOT NULL DEFAULT 0,
    branch TEXT,
    prNumber INTEGER,
    headSha TEXT,
    metricsJson TEXT,
    reason TEXT,
    updatedAt TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    flagId TEXT,
    type TEXT NOT NULL,
    message TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pid INTEGER,
    startedAt TEXT NOT NULL,
    finishedAt TEXT,
    status TEXT NOT NULL,
    note TEXT
  ) STRICT;
`;

const UPSERT_FLAG = `
  INSERT INTO flags (id, status, retryCount, branch, prNumber, headSha, metricsJson, reason, updatedAt)
  VALUES (:id, :status, :retryCount, :branch, :prNumber, :headSha, :metricsJson, :reason, :updatedAt)
  ON CONFLICT (id) DO UPDATE SET
    status = excluded.status, retryCount = excluded.retryCount, branch = excluded.branch,
    prNumber = excluded.prNumber, headSha = excluded.headSha, metricsJson = excluded.metricsJson,
    reason = excluded.reason, updatedAt = excluded.updatedAt
`;

const NEW_FLAG = {
  status: STATUS.QUEUED,
  retryCount: 0,
  branch: null,
  prNumber: null,
  headSha: null,
  metricsJson: null,
  reason: null,
};

export class Store {
  #db;
  #now;

  constructor(path, { now = () => new Date() } = {}) {
    this.#db = new DatabaseSync(path);
    this.#now = () => now().toISOString();
    // FULL makes every commit survive a power cut, not only a process crash.
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
    this.#db.exec(SCHEMA);
  }

  close() {
    this.#db.close();
  }

  #transaction(action) {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  getFlag(id) {
    return this.#db.prepare('SELECT * FROM flags WHERE id = ?').get(id) ?? null;
  }

  listFlags() {
    return this.#db.prepare('SELECT * FROM flags ORDER BY id').all();
  }

  /** Creates the flag or changes only the columns named in `changes`. */
  saveFlag(id, changes) {
    const current = this.getFlag(id) ?? NEW_FLAG;
    this.#db.prepare(UPSERT_FLAG).run({ ...current, ...changes, id, updatedAt: this.#now() });
    return this.getFlag(id);
  }

  /** Stores the classifier's result without disturbing flags whose cleanup has already begun. */
  saveClassification({ queue, ledger }) {
    const verdicts = [
      ...queue.map(({ id, baseline }) => ({
        id,
        changes: { status: STATUS.QUEUED, metricsJson: JSON.stringify({ baseline }), reason: null },
      })),
      ...ledger.map(({ flagId, reason }) => ({
        id: flagId,
        changes: { status: STATUS.REFUSED, reason },
      })),
    ];
    this.#transaction(() => {
      for (const { id, changes } of verdicts) {
        const current = this.getFlag(id);
        if (current && !RECLASSIFIABLE.has(current.status)) continue;
        this.saveFlag(id, changes);
        this.addEvent({ flagId: id, type: changes.status, message: changes.reason ?? 'approved for cleanup' });
      }
    });
  }

  addEvent({ flagId = null, type, message }) {
    this.#db
      .prepare('INSERT INTO events (at, flagId, type, message) VALUES (?, ?, ?, ?)')
      .run(this.#now(), flagId, type, message);
  }

  listEvents() {
    return this.#db.prepare('SELECT * FROM events ORDER BY id').all();
  }

  startRun(pid = process.pid) {
    const { lastInsertRowid } = this.#db
      .prepare("INSERT INTO runs (pid, startedAt, status) VALUES (?, ?, 'RUNNING')")
      .run(pid, this.#now());
    return Number(lastInsertRowid);
  }

  finishRun(id, note = null) {
    this.#db
      .prepare("UPDATE runs SET status = 'FINISHED', finishedAt = ?, note = ? WHERE id = ?")
      .run(this.#now(), note, id);
  }

  /**
   * Marks interrupted runs as crashed. Call it while holding the lock: only then is every
   * run still marked RUNNING known to be dead.
   */
  recordRecovery({ deadPid, message }) {
    this.#transaction(() => {
      const at = this.#now();
      const { changes } = this.#db
        .prepare("UPDATE runs SET status = 'CRASHED', finishedAt = ?, note = ? WHERE status = 'RUNNING'")
        .run(at, message);
      if (Number(changes) === 0) {
        this.#db
          .prepare("INSERT INTO runs (pid, startedAt, finishedAt, status, note) VALUES (?, ?, ?, 'CRASHED', ?)")
          .run(deadPid, at, at, message);
      }
      this.addEvent({ type: 'LOCK_RECOVERED', message });
    });
  }

  listRuns() {
    return this.#db.prepare('SELECT * FROM runs ORDER BY id').all();
  }
}
