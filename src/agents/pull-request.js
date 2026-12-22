import { MERGE_POLICY } from '../config.js';
import { FLAG_TRAILER } from '../repo/git.js';

const REBASE_NOTE =
  'Every GhostFlag pull request removes an entry from `flags.json`. After you merge one of them, ' +
  'rebase the others before merging, because their `flags.json` changes can conflict.';

function describeComplexity({ baseline, after }) {
  if (!baseline || !after) return 'not measured';
  const change = after.complexity - baseline.complexity;
  return `${baseline.complexity} before, ${after.complexity} after (${change > 0 ? '+' : ''}${change})`;
}

/** Writes the title and body of a cleanup pull request from what the database knows about the flag. */
export function describePullRequest({ flagId, metrics = {}, mergePolicy = null }) {
  const { files = [], winningValue } = metrics;
  const lines = [`Removes the stale feature flag \`${flagId}\`.`];
  if (winningValue !== undefined) lines.push(`Its value was permanently \`${winningValue}\`.`);
  if (files.length > 0) {
    lines.push('', '## Flag Manifest', '', ...files.map((file) => `- \`${file}\``), '- `flags.json`');
    lines.push('', `AST complexity of these files: ${describeComplexity(metrics)}`);
  }
  if (mergePolicy === MERGE_POLICY.PR_READY) lines.push('', `> ${REBASE_NOTE}`);
  lines.push('', `${FLAG_TRAILER}: ${flagId}`);
  return { title: `chore(flags): remove stale flag ${flagId}`, body: lines.join('\n') };
}
