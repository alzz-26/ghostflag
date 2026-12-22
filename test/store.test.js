import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { STATUS, Store } from '../src/state/store.js';
import { createTempDir } from './helpers/target-repo.js';

let temp;
let path;
let store;

beforeEach(() => {
  temp = createTempDir();
  path = join(temp.path, 'test.db');
  store = new Store(path);
});

afterEach(() => {
  store.close();
  temp.remove();
});

const approved = (id) => ({ id, baseline: { complexity: 3, maxNesting: 1 } });
const refused = (flagId) => ({ flagId, reason: 'R1: type must be "release"' });
const statuses = () => store.listFlags().map(({ id, status }) => `${id} ${status}`);

describe('Store', () => {
  it('changes only the named columns and survives a restart', () => {
    store.saveFlag('a', { branch: 'ghostflag/a', retryCount: 2 });
    store.saveFlag('a', { status: STATUS.PR_OPEN, prNumber: 7 });
    store.close();
    store = new Store(path);
    expect(store.getFlag('a')).toMatchObject({
      status: STATUS.PR_OPEN,
      retryCount: 2,
      branch: 'ghostflag/a',
      prNumber: 7,
    });
  });

  it('stores the queue and the refusal ledger with an audit trail', () => {
    store.saveClassification({ queue: [approved('a')], ledger: [refused('b')] });
    expect(statuses()).toEqual(['a QUEUED', 'b REFUSED']);
    expect(JSON.parse(store.getFlag('a').metricsJson)).toEqual({ baseline: { complexity: 3, maxNesting: 1 } });
    expect(store.getFlag('b').reason).toMatch(/^R1/);
    expect(store.listEvents().map(({ flagId, type }) => `${flagId} ${type}`)).toEqual(['a QUEUED', 'b REFUSED']);
  });

  it('lets a later scan change a verdict but not a cleanup in progress', () => {
    store.saveClassification({ queue: [approved('a')], ledger: [refused('b')] });
    store.saveFlag('a', { status: STATUS.PR_OPEN });
    store.saveClassification({ queue: [approved('b')], ledger: [refused('a')] });
    expect(statuses()).toEqual(['a PR_OPEN', 'b QUEUED']);
    expect(store.getFlag('b').reason).toBeNull();
  });

  it('tracks finished runs separately from crashed ones', () => {
    store.finishRun(store.startRun(10), 'done');
    store.startRun(11);
    store.recordRecovery({ deadPid: 11, message: 'recovered' });
    expect(store.listRuns()).toMatchObject([
      { pid: 10, status: 'FINISHED', note: 'done' },
      { pid: 11, status: 'CRASHED', note: 'recovered' },
    ]);
  });

  it('rolls back a classification that fails part-way', () => {
    const broken = { queue: [approved('a')], ledger: [{ flagId: 'b', reason: {} }] };
    expect(() => store.saveClassification(broken)).toThrow();
    expect(store.listFlags()).toEqual([]);
  });
});

describe('loadConfig', () => {
  it('requires a target repository', () => {
    expect(() => loadConfig({})).toThrow('TARGET_REPO_PATH');
  });

  it('applies defaults and reads a custom accessor list', () => {
    expect(loadConfig({ TARGET_REPO_PATH: 'x' })).toMatchObject({ baseBranch: 'main', gitBin: 'git' });
    expect(loadConfig({ TARGET_REPO_PATH: 'x' }).accessors).toContain('isEnabled');
    const env = { TARGET_REPO_PATH: 'x', FLAG_ACCESSORS: ' check, ,feature ' };
    expect(loadConfig(env).accessors).toEqual(['check', 'feature']);
  });
});
