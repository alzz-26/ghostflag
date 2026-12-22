/**
 * Bounds a flag lookup whose key is read from a Map, object or array written out in the same file.
 *
 * The contents count as known only when every entry is a constant and nothing in the file could add
 * to them. A collection that is exported, passed on or written to stays unbounded.
 */
import { CALLS, MEMBERS, nameOf } from './nodes.js';

/** Methods that return one of the collection's values. */
const VALUE_READERS = new Set(['get', 'at', 'find', 'findLast']);

/** Methods that cannot add a value to the collection. */
const READ_METHODS = new Set([
  ...VALUE_READERS,
  'entries',
  'every',
  'filter',
  'forEach',
  'has',
  'includes',
  'indexOf',
  'join',
  'keys',
  'map',
  'slice',
  'some',
  'values',
]);

const WRITE_POSITIONS = new Set([
  'AssignmentExpression.left',
  'AssignmentPattern.left',
  'ForInStatement.left',
  'ForOfStatement.left',
  'ArrayPattern.elements',
  'RestElement.argument',
]);

/** Syntax that leaves the value it wraps unchanged. */
const WRAPPERS = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
]);

const isPrimitive = (value) => Object(value) !== value;

/** Steps inside TypeScript wrappers such as `value as const` and `value!`. */
function unwrap(path) {
  return WRAPPERS.has(path.node?.type) ? unwrap(path.get('expression')) : path;
}

function outermost(path) {
  return WRAPPERS.has(path.parent.type) ? outermost(path.parentPath) : path;
}

/** Finds the only value a local variable ever holds, or null when that is not certain. */
function findInitializer(path) {
  const binding = path.isIdentifier() ? path.scope.getBinding(path.node.name) : null;
  if (!binding?.constant || !binding.path.isVariableDeclarator()) return null;
  const { id, init } = binding.path.node;
  return id.type === 'Identifier' && init ? { binding, value: unwrap(binding.path.get('init')) } : null;
}

/** For `T.get(x)`, `T.at(x)`, `T[x]` or `T.x`, returns the path of `T`. */
function findCollection(path) {
  const isCall = CALLS.has(path.node.type);
  const member = isCall ? path.get('callee') : path;
  if (!MEMBERS.has(member.node.type)) return null;
  return isCall && !VALUE_READERS.has(nameOf(member.node)) ? null : member.get('object');
}

function isWritten(path) {
  const { parent, parentPath, key, listKey } = path;
  return WRITE_POSITIONS.has(`${parent.type}.${listKey ?? key}`) || parentPath.parent?.type === 'ObjectPattern';
}

function isReadOnlyUse(reference) {
  if (reference.parent?.type === 'TSTypeQuery') return true;
  if (!MEMBERS.has(reference.parent?.type) || reference.key !== 'object') return false;
  const member = outermost(reference.parentPath);
  return member.key === 'callee' ? READ_METHODS.has(nameOf(reference.parent)) : !isWritten(member);
}

function isBuiltInMap(path) {
  return (
    path.isNewExpression() && path.get('callee').isIdentifier({ name: 'Map' }) && !path.scope.getBinding('Map')
  );
}

function readValues(path) {
  const isMap = isBuiltInMap(path);
  const literal = isMap ? unwrap(path.get('arguments.0')) : path;
  if (!literal.isArrayExpression() && (isMap || !literal.isObjectExpression())) return null;
  const { confident, value } = literal.evaluate();
  if (!confident) return null;
  const values = isMap ? value.map((entry) => entry?.[1]) : Object.values(value);
  return values.every(isPrimitive) ? values : null;
}

/**
 * Lists every value a lookup key can take when it comes from a static local collection, either
 * directly or through one local variable. Returns null when the key is not bounded that way.
 */
export function valuesFromLocalCollection(path) {
  const key = unwrap(path);
  const collection = findCollection(findInitializer(key)?.value ?? key);
  const source = collection && findInitializer(collection);
  return source?.binding.referencePaths.every(isReadOnlyUse) ? readValues(source.value) : null;
}
