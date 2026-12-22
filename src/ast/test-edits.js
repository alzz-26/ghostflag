/**
 * Checks the edits made to a test file while a flag was removed.
 *
 * Two rules keep a worker from bending tests to fit its code. A test file may only lose code, never
 * gain any. And every test must survive word for word, unless it covers the flag's losing value.
 */
import traverse from '@babel/traverse';
import { parseSource } from './analyze.js';
import { isDistinctiveId } from './flag-index.js';

const TEST_DIR = /(?:^|\/)(?:tests?|__tests__)\//i;
const TEST_SUFFIX = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const TESTS = new Set(['it', 'test']);
const GROUPS = new Set(['describe', 'suite']);
const HOOKS = new Set(['beforeEach', 'beforeAll', 'before', 'afterEach', 'afterAll', 'after']);
const PREVIEW_LENGTH = 60;

export const isTestFile = (file) => TEST_DIR.test(file) || TEST_SUFFIX.test(file);

/** The leading name of a call, so that `it.skip`, `it.each(rows)` and `it.each`rows`` all give `it`. */
function rootName(node) {
  if (node.type === 'Identifier') return node.name;
  const inner = node.object ?? node.callee ?? node.tag;
  return inner ? rootName(inner) : null;
}

const isFunction = (node) => node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression';
const within = (inner, outer) => inner.start >= outer.start && inner.end <= outer.end;

function readTokens(ast, code) {
  return ast.tokens
    .filter(({ type }) => type !== 'CommentLine' && type !== 'CommentBlock')
    .map(({ start, end, type }) => ({ start, end, label: type.label, text: code.slice(start, end) }))
    // Removing an item can leave or drop a separator, which changes nothing.
    .filter(({ text }) => text !== '' && text !== ',' && text !== ';');
}

function isFlagLiteral(node, flagId) {
  if (node.type === 'StringLiteral') return node.value === flagId;
  return node.type === 'TemplateLiteral' && node.quasis.length === 1 && node.quasis[0].value.cooked === flagId;
}

/** Parses a test file into its tokens and the blocks that matter for judging an edit. */
function readTestFile(code, file, flagId) {
  const ast = parseSource(code, file, { tokens: true });
  const blocks = { tests: [], groups: [], hooks: [], flagCalls: [] };
  traverse(ast, {
    CallExpression({ node }) {
      if (node.arguments.some((argument) => isFlagLiteral(argument, flagId))) blocks.flagCalls.push(node);
      const name = rootName(node.callee);
      if (HOOKS.has(name)) blocks.hooks.push(node);
      if (!node.arguments.some(isFunction)) return;
      if (TESTS.has(name)) blocks.tests.push(node);
      if (GROUPS.has(name)) blocks.groups.push(node);
    },
  });
  return { code, tokens: readTokens(ast, code), ...blocks };
}

const textOf = ({ code }, { start, end }) => code.slice(start, end);

/** The groups around a test, and the hooks that run for it. */
function surroundingsOf(test, { groups, hooks }) {
  const enclosing = groups.filter((group) => within(test, group));
  const applies = (hook) => groups.filter((group) => within(hook, group)).every((group) => enclosing.includes(group));
  return { titles: enclosing.map((group) => group.arguments[0]), hooks: hooks.filter(applies) };
}

/** Whether a test sets the flag to its losing value, or names the flag without saying which value it uses. */
function coversLosingValue(test, source, { flagId, winningValue }) {
  const { titles, hooks } = surroundingsOf(test, source);
  const scopes = [test, ...hooks];
  const calls = source.flagCalls.filter((call) => scopes.some((scope) => within(call, scope)));
  const values = calls
    .flatMap((call) => call.arguments)
    .filter(({ type }) => type === 'BooleanLiteral')
    .map(({ value }) => value);
  if (values.length > 0) return values.some((value) => value !== winningValue);
  const isNamed = [...scopes, ...titles].some((node) => textOf(source, node).includes(flagId));
  return calls.length > 0 || (isDistinctiveId(flagId) && isNamed);
}

/** The text of a test without its title and without calls that only set the flag. */
function signatureOf(test, { tokens, flagCalls }) {
  const ignored = [test.arguments[0], ...flagCalls];
  return tokens
    .filter((token) => within(token, test) && !ignored.some((node) => within(token, node)))
    .map(({ text }) => text)
    .join(' ');
}

/** Finds the first token of `after` that is not left over from `before`, reading both in order. */
function findAddedToken(before, after, flagId) {
  let position = 0;
  // A title that named the flag has to be reworded, so another string may take its place.
  const isReworded = (old, token) =>
    old.label === token.label && /^['"`]/.test(old.text) && isDistinctiveId(flagId) && old.text.includes(flagId);
  return after.find((token) => {
    const isKept = (old) => old.text === token.text || isReworded(old, token);
    while (position < before.length && !isKept(before[position])) position += 1;
    position += 1;
    return position > before.length;
  });
}

function findChangedTests(before, after, flag) {
  const remaining = after.tests.map((test) => signatureOf(test, after));
  return before.tests
    .filter((test) => !coversLosingValue(test, before, flag))
    .filter((test) => {
      const position = remaining.indexOf(signatureOf(test, before));
      if (position >= 0) remaining.splice(position, 1);
      return position < 0;
    });
}

/**
 * Returns one sentence per forbidden edit.
 * @param {{ file: string, before: string, after: string, flagId: string, winningValue: boolean }} edit
 *   `after` is empty when the file was deleted
 */
export function findForbiddenTestEdits({ file, before, after, flagId, winningValue }) {
  const old = readTestFile(before, file, flagId);
  const current = readTestFile(after, file, flagId);
  const added = findAddedToken(old.tokens, current.tokens, flagId);
  const problems = findChangedTests(old, current, { flagId, winningValue }).map((test) => {
    const title = textOf(old, test.arguments[0]);
    return `${file}: the test ${title} covers surviving behaviour and must stay unchanged`;
  });
  if (added) {
    const preview = after.slice(added.start, added.start + PREVIEW_LENGTH).split('\n')[0];
    problems.push(`${file}: test files may only lose code, but this was added or rewritten: ${preview}`);
  }
  return problems;
}
