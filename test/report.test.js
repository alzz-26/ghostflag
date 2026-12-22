import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collectReport, renderHtml, renderMarkdown } from '../src/report.js';
import { STATUS, Store } from '../src/state/store.js';
import { PASSING_ANALYSIS } from './helpers/shop.js';

let store;

beforeEach(() => {
  store = new Store(':memory:', { now: () => new Date('2026-12-23T02:00:00Z') });
  store.recordRecovery({ deadPid: 42, message: 'stale lock recovered (dead PID 42)' });
  store.saveFlag('shipped', { status: STATUS.PR_READY, prNumber: 3, headSha: 'abc123' });
  store.mergeMetrics('shipped', {
    baseline: { complexity: 9 },
    after: { complexity: 5 },
    sonar: { ...PASSING_ANALYSIS, cognitiveComplexity: { before: 21, after: 6 } },
  });
  store.saveFlag('refused', { status: STATUS.REFUSED, reason: 'R1: type must be "release"' });
  store.saveFlag('blocked', { status: STATUS.BLOCKED, retryCount: 1, reason: 'SURVIVING_TEST_FAILURE: a | <b>' });
  store.addEvent({ flagId: 'blocked', type: 'RETRY', message: 'second attempt' });
  store.addEvent({ flagId: 'blocked', type: 'RESUMED', message: 'completed steps skipped: reconciler' });
});

afterEach(() => store.close());

const rowsOf = (title) => collectReport(store).sections.find((section) => section.title.startsWith(title)).rows;

describe('collectReport', () => {
  it('takes every number from the database', () => {
    expect(rowsOf('Summary')).toEqual([
      ['BLOCKED', 1],
      ['PR_READY', 1],
      ['REFUSED', 1],
    ]);
    expect(rowsOf('Shipped')).toEqual([
      ['shipped', 'PR_READY', '#3', 'abc123', '9 → 5 (-4)', '21 → 6 (-15)', '7 → 3 (-4)', 'OK', 0],
    ]);
    expect(rowsOf('Refused')).toEqual([['refused', 'R1: type must be "release"']]);
    expect(rowsOf('Blocked')).toEqual([['blocked', 'none opened', 1, 'SURVIVING_TEST_FAILURE: a | <b>']]);
  });

  it('follows the database when it changes', () => {
    store.saveFlag('shipped', { status: STATUS.BLOCKED, reason: 'changed' });
    expect(rowsOf('Shipped')).toEqual([]);
    expect(rowsOf('Blocked')).toHaveLength(2);
  });

  it('lists recoveries with their time and skipped steps, and the crashed run', () => {
    const at = '2026-12-23T02:00:00.000Z';
    expect(rowsOf('Crash')).toEqual([
      [at, '-', 'LOCK_RECOVERED', 'stale lock recovered (dead PID 42)'],
      [at, 'blocked', 'RESUMED', 'completed steps skipped: reconciler'],
    ]);
    expect(rowsOf('Runs')).toEqual([[1, 42, at, at, 'CRASHED', 'stale lock recovered (dead PID 42)']]);
    expect(rowsOf('What happened')).toHaveLength(2);
  });

  it('says so when something was not measured', () => {
    store.saveFlag('merged-by-hand', { status: STATUS.MERGED, prNumber: 9, headSha: 'def' });
    expect(rowsOf('Shipped')[0].slice(4)).toEqual(Array(5).fill('not measured'));
  });
});

describe('rendering', () => {
  it('keeps table cells intact in Markdown', () => {
    expect(renderMarkdown(collectReport(store))).toContain(String.raw`SURVIVING_TEST_FAILURE: a \| <b> |`);
  });

  it('escapes HTML and needs no other file', () => {
    const html = renderHtml(collectReport(store));
    expect(html).toContain('SURVIVING_TEST_FAILURE: a | &lt;b&gt;');
    expect(html).not.toMatch(/<script|<link|src=/);
  });

  it('renders an empty database', () => {
    const empty = new Store(':memory:');
    expect(renderMarkdown(collectReport(empty))).toContain('None.');
    empty.close();
  });
});
