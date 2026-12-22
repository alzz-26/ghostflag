import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findForbiddenTestEdits, isTestFile } from '../ast/test-edits.js';
import { FLAGS_FILE, isExactRemoval, readText } from '../repo/flags-file.js';
import { findMentions } from './archaeologist.js';

export const VIOLATION = Object.freeze({
  OUT_OF_SCOPE_FILE: 'OUT_OF_SCOPE_FILE',
  FLAG_STILL_REFERENCED: 'FLAG_STILL_REFERENCED',
  UNPARSEABLE_FILE: 'UNPARSEABLE_FILE',
  REGISTRY_EDITED: 'REGISTRY_EDITED',
  TEST_REWRITTEN: 'TEST_REWRITTEN',
});

const violation = (code, detail) => `${code}: ${detail}`;

function readOrEmpty(repoPath, file) {
  const path = join(repoPath, file);
  return existsSync(path) ? readText(path) : '';
}

function checkTests({ repoPath, git, base, edited, unparseable, flagId, winningValue }) {
  return edited
    .filter((file) => isTestFile(file) && !unparseable.includes(file))
    .flatMap((file) => {
      const before = git.readAt(base, file);
      return findForbiddenTestEdits({ file, before, after: readOrEmpty(repoPath, file), flagId, winningValue });
    })
    .map((detail) => violation(VIOLATION.TEST_REWRITTEN, detail));
}

/**
 * Judges a worker's changes without trusting the worker: what changed since `base`, and what is left.
 * @returns {string[]} one line per violation, empty when the diff is in scope
 */
export function checkDiffScope({ repoPath, git, base, scan, flagId, manifestFiles, winningValue }) {
  const changed = git.changedFiles(base);
  const allowed = new Set([...manifestFiles, FLAGS_FILE]);
  const edited = changed.filter((file) => manifestFiles.includes(file));
  const unparseable = scan.scans.filter(({ file, metrics }) => !metrics && edited.includes(file)).map(({ file }) => file);
  const registryIsExact = isExactRemoval({
    baseText: git.readAt(base, FLAGS_FILE),
    currentText: readOrEmpty(repoPath, FLAGS_FILE),
    flagId,
  });

  return [
    ...changed
      .filter((file) => !allowed.has(file))
      .map((file) => violation(VIOLATION.OUT_OF_SCOPE_FILE, `${file} is not in the Flag Manifest`)),
    ...findMentions(scan, flagId).map(({ file, line }) =>
      violation(VIOLATION.FLAG_STILL_REFERENCED, `${file}:${line} still names ${flagId}`),
    ),
    ...unparseable.map((file) => violation(VIOLATION.UNPARSEABLE_FILE, `${file} has a syntax error`)),
    ...(registryIsExact
      ? []
      : [violation(VIOLATION.REGISTRY_EDITED, `${FLAGS_FILE} must only lose the ${flagId} entry`)]),
    ...checkTests({ repoPath, git, base, edited, unparseable, flagId, winningValue }),
  ];
}
