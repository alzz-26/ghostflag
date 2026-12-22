import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTargetRepo } from './target-repo.js';

export function flagDefinition(id, changes = {}) {
  return {
    id,
    type: 'release',
    environments: { dev: 100, staging: 100, prod: 100 },
    daysSinceLastChange: 60,
    targetingRules: [],
    overrides: [],
    winningValue: true,
    ...changes,
  };
}

const featureCode = (id) => `import { isEnabled } from './flags.js';

export function ${id}() {
  if (isEnabled('${id}')) {
    return 'new';
  }
  return 'old';
}
`;

const CLEAN_CODE = (id) => `export function ${id}() {
  return 'new';
}
`;

const featureTest = (id) => `import { ${id} } from '../src/${id}.js';
import { forceFlag } from '../src/flags.js';

it('is new', () => {
  expect(${id}()).toBe('new');
});

it('was old', () => {
  forceFlag('${id}', false);
  expect(${id}()).toBe('old');
});
`;

const CLEAN_TEST = (id) => `import { ${id} } from '../src/${id}.js';

it('is new', () => {
  expect(${id}()).toBe('new');
});
`;

/**
 * Stands in for the shop's test runner: tests/contract.test.js fails once src/legacy.js loses its flag.
 * It splits the file name because the archaeologist treats an id inside a path as a reference.
 */
const RUNNER = `import { readFileSync } from 'node:fs';

if (readFileSync('src/lega' + 'cy.js', 'utf8').includes('isEnabled')) process.exit(0);
console.error(' FAIL  tests/contract.test.js > keeps the contract');
process.exit(1);
`;

/** A small repository with one feature per flag. */
export function createShop(ids, definitions = ids.map((id) => flagDefinition(id))) {
  const files = { 'flags.json': definitions, 'src/flags.js': 'export const isEnabled = (flagId) => Boolean(flagId);\n' };
  for (const id of ids) {
    files[`src/${id}.js`] = featureCode(id);
    files[`tests/${id}.test.js`] = featureTest(id);
  }
  files['tests/contract.test.js'] = "it('keeps the contract', () => {});\n";
  files['package.json'] = { type: 'module', scripts: { test: 'node run-tests.js' } };
  files['run-tests.js'] = RUNNER;
  return createTargetRepo(files);
}

/** Does what a well-behaved Tirion run does for one flag. */
export function cleanFlag(cwd, id) {
  writeFileSync(join(cwd, `src/${id}.js`), CLEAN_CODE(id));
  writeFileSync(join(cwd, `tests/${id}.test.js`), CLEAN_TEST(id));
}

export const readFile = (repo, file) => readFileSync(join(repo.cwd, file), 'utf8');

/** Keeps pull requests in memory and reads their head commit from the real local origin. */
export function createFakeGitHub(git) {
  const pulls = [];
  const labels = [];
  const merged = [];
  const refresh = (pull) => ({ ...pull, headSha: git.remoteSha(pull.branch) });
  return {
    pulls,
    labels,
    merged,
    findPullRequests: async (branch) => pulls.filter((pull) => pull.branch === branch).map(refresh),
    getPullRequest: async (number) => refresh(pulls.find((pull) => pull.number === number)),
    async createPullRequest({ branch, title, body }) {
      const pull = { number: pulls.length + 1, isOpen: true, isMerged: false, branch, title, body };
      pulls.push(pull);
      return refresh(pull);
    },
    listCheckRuns: async (headSha) => [
      { name: 'SonarQube Cloud Code Analysis', status: 'completed', conclusion: 'success', headSha },
    ],
    addLabels: async (number, names) => labels.push([number, ...names]),
    mergePullRequest: async (request) => merged.push(request),
  };
}

export const PASSING_ANALYSIS = Object.freeze({
  gate: 'OK',
  issueCount: 0,
  issues: [],
  newViolations: 0,
  files: ['src/alpha.js'],
  cognitiveComplexity: { before: 1, after: 0 },
  ncloc: { before: 7, after: 3 },
});
