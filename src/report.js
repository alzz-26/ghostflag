import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATUS } from './state/store.js';

const SHIPPED = new Set([STATUS.PR_READY, STATUS.MERGED]);
const RECOVERY_EVENTS = new Set([
  'LOCK_RECOVERED',
  'RESUMED',
  'SURGERY_SKIPPED',
  'WORKTREE_RESET',
  'REBASE_ABORTED',
]);
const NOT_MEASURED = 'not measured';

const parseMetrics = ({ metricsJson }) => JSON.parse(metricsJson ?? '{}');

function describeChange(before, after) {
  if (before === undefined || after === undefined) return NOT_MEASURED;
  const change = after - before;
  return `${before} → ${after} (${change > 0 ? '+' : ''}${change})`;
}

function shippedRow(flag) {
  const { baseline, after, sonar } = parseMetrics(flag);
  return [
    flag.id,
    flag.status,
    `#${flag.prNumber}`,
    flag.headSha,
    describeChange(baseline?.complexity, after?.complexity),
    describeChange(sonar?.cognitiveComplexity?.before, sonar?.cognitiveComplexity?.after),
    describeChange(sonar?.ncloc?.before, sonar?.ncloc?.after),
    sonar?.gate ?? NOT_MEASURED,
    sonar?.issueCount ?? NOT_MEASURED,
  ];
}

const eventRow = ({ at, flagId, type, message }) => [at, flagId ?? '-', type, message];
const EVENT_COLUMNS = ['Time (UTC)', 'Flag', 'Event', 'Details'];

function summarize(flags) {
  const statuses = [...new Set(flags.map(({ status }) => status))].sort((left, right) => left.localeCompare(right));
  return statuses.map((status) => [status, flags.filter((flag) => flag.status === status).length]);
}

/** Collects the whole report from the SQLite tables and nothing else. */
export function collectReport(store) {
  const flags = store.listFlags();
  const events = store.listEvents();
  const withStatus = (status) => flags.filter((flag) => flag.status === status);
  const blocked = withStatus(STATUS.BLOCKED);
  const blockedIds = new Set(blocked.map(({ id }) => id));
  return {
    title: 'GhostFlag morning report',
    intro: `Built only from GhostFlag's SQLite database, which was last written at ${events.at(-1)?.at ?? 'no time yet'}.`,
    sections: [
      {
        title: 'Summary',
        source: 'flags.status',
        columns: ['Status', 'Flags'],
        rows: summarize(flags),
      },
      {
        title: 'Shipped and verified pull requests',
        source: 'flags.prNumber, flags.headSha and flags.metricsJson. Sonar compares only the files each pull request changed',
        columns: ['Flag', 'Status', 'PR', 'Head SHA', 'AST complexity', 'Sonar cognitive complexity', 'Lines of code', 'Quality gate', 'New issues'],
        rows: flags.filter(({ status }) => SHIPPED.has(status)).map(shippedRow),
      },
      {
        title: 'Crash and stale-lock recovery',
        source: 'events',
        columns: EVENT_COLUMNS,
        rows: events.filter(({ type }) => RECOVERY_EVENTS.has(type)).map(eventRow),
      },
      {
        title: 'Runs',
        source: 'runs',
        columns: ['Run', 'PID', 'Started (UTC)', 'Ended (UTC)', 'Status', 'Note'],
        rows: store.listRuns().map((run) => [
          run.id,
          run.pid ?? '-',
          run.startedAt,
          run.finishedAt ?? '-',
          run.status,
          run.note ?? '-',
        ]),
      },
      {
        title: 'Refused by the 5-rule safety policy',
        source: 'flags.reason',
        columns: ['Flag', 'Rules broken'],
        rows: withStatus(STATUS.REFUSED).map(({ id, reason }) => [id, reason]),
      },
      {
        title: 'Blocked by the gatekeeper or a surviving test',
        source: 'flags.reason, flags.prNumber and flags.retryCount',
        columns: ['Flag', 'PR', 'Retries used', 'Reason'],
        rows: blocked.map(({ id, prNumber, retryCount, reason }) => [
          id,
          prNumber === null ? 'none opened' : `#${prNumber}`,
          retryCount,
          reason,
        ]),
      },
      {
        title: 'What happened to the blocked flags',
        source: 'events',
        columns: EVENT_COLUMNS,
        rows: events.filter(({ flagId }) => blockedIds.has(flagId)).map(eventRow),
      },
      {
        title: 'Errors',
        source: 'events',
        columns: EVENT_COLUMNS,
        rows: events.filter(({ type }) => type === 'ERROR').map(eventRow),
      },
    ],
  };
}

function collapseNewlines(text) {
  if (!text.includes('\n')) return text;
  const parts = [];
  let index = 0;
  while (index < text.length) {
    const newline = text.indexOf('\n', index);
    if (newline === -1) {
      parts.push(text.slice(index));
      break;
    }
    let before = newline;
    while (before > index && /\s/.test(text[before - 1])) before -= 1;
    parts.push(text.slice(index, before), ' ');
    let after = newline + 1;
    while (after < text.length && /\s/.test(text[after])) after += 1;
    index = after;
  }
  return parts.join('');
}

const toMarkdownCell = (value) =>
  collapseNewlines(String(value).replaceAll('\\', '\\\\').replaceAll('|', String.raw`\|`));
const toMarkdownRow = (cells) => `| ${cells.map(toMarkdownCell).join(' | ')} |`;

function toMarkdownSection({ title, source, columns, rows }) {
  const body =
    rows.length > 0 ? [columns, columns.map(() => '---'), ...rows].map(toMarkdownRow).join('\n') : 'None.';
  return `## ${title}\n\n${body}\n\nSource: ${source}.`;
}

export function renderMarkdown({ title, intro, sections }) {
  const parts = [`# ${title}`, intro, ...sections.map(toMarkdownSection)];
  return `${parts.join('\n\n')}\n`;
}

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ENTITIES[character]);

function toHtmlRow(tag) {
  const toCell = (cell) => `<${tag}>${escapeHtml(cell)}</${tag}>`;
  return (cells) => `<tr>${cells.map(toCell).join('')}</tr>`;
}

function toHtmlSection({ title, source, columns, rows }) {
  const table = `<div class="scroll"><table><thead>${toHtmlRow('th')(columns)}</thead><tbody>${rows.map(toHtmlRow('td')).join('')}</tbody></table></div>`;
  const body = rows.length > 0 ? table : '<p>None.</p>';
  return `<section><h2>${escapeHtml(title)}</h2>${body}<p class="source">Source: ${escapeHtml(source)}.</p></section>`;
}

const STYLE = `
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 75rem; margin: 2rem auto; padding: 0 1rem; }
  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; font-size: 0.875rem; }
  th, td { border: 1px solid #8886; padding: 0.4rem 0.6rem; text-align: left; vertical-align: top; }
  td { overflow-wrap: anywhere; min-width: 5rem; }
  .source { font-size: 0.8rem; opacity: 0.75; }
`;

export function renderHtml({ title, intro, sections }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(intro)}</p>
${sections.map(toHtmlSection).join('\n')}
</body>
</html>
`;
}

/** Writes morning-report.md and morning-report.html. */
export function writeMorningReport(store, directory) {
  const report = collectReport(store);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'morning-report.md'), renderMarkdown(report));
  writeFileSync(join(directory, 'morning-report.html'), renderHtml(report));
}
