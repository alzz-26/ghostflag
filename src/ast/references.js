/**
 * Finds flag references in one AST node.
 *
 * A reference is static when the exact id is written where a flag is looked up or declared, so
 * removing it is a local edit. Everything else is dynamic: ids that are assembled, aliased,
 * passed around as data, or read through a flag accessor whose argument is not known.
 */
import { valuesFromLocalCollection } from './local-collections.js';
import { CALLS, MEMBERS, nameOf } from './nodes.js';

// Below this many letters and digits, a partly known string such as `${a}-${b}` says nothing.
const MIN_KNOWN_CHARACTERS = 3;
const RELATIVE_MODULE = /^\.{1,2}\//;
const MODULE_REFERENCES = new Set([
  'ImportDeclaration',
  'ExportNamedDeclaration',
  'ExportAllDeclaration',
  'ImportExpression',
]);

const asStatic = (id) => ({ id, kind: 'static', via: 'literal' });
const asDynamic = (via) => (id) => ({ id, kind: 'dynamic', via });

const isConcatenation = (node) => node.type === 'BinaryExpression' && node.operator === '+';
const isPlainTemplate = (node) => node.type === 'TemplateLiteral' && node.expressions.length === 0;
const isLiteral = (node) => node.type === 'StringLiteral' || isPlainTemplate(node);
const inObjectPattern = (path) => path.parentPath?.node.type === 'ObjectPattern';

function isStaticPosition(path) {
  const { parent, key, listKey, parentPath } = path;
  if (CALLS.has(parent.type)) return listKey === 'arguments';
  if (MEMBERS.has(parent.type)) return key === 'property';
  if (parent.type === 'ObjectProperty') return key === 'key' && !inObjectPattern(parentPath);
  if (parent.type === 'JSXExpressionContainer') return parentPath.parent.type === 'JSXAttribute';
  return ['ObjectMethod', 'JSXAttribute', 'TSLiteralType'].includes(parent.type);
}

function fromText(text, path, index) {
  if (index.has(text)) {
    return [isStaticPosition(path) ? asStatic(text) : asDynamic('id used as data')(text)];
  }
  // Text with spaces is prose, such as a log message or a test title, not a lookup key.
  const isKeyLike = !/\s/.test(text) && !RELATIVE_MODULE.test(text);
  return isKeyLike ? index.idsWithin(text).map(asDynamic('id inside a longer string')) : [];
}

function fromString(path, index) {
  return MODULE_REFERENCES.has(path.parent.type) ? [] : fromText(path.node.value, path, index);
}

/** Flattens a template or concatenation into its known text, with null for each unknown part. */
function knownParts(node) {
  if (node.type === 'StringLiteral') return [node.value];
  if (node.type === 'TemplateLiteral') {
    return node.quasis.flatMap((quasi, position) => {
      const expression = node.expressions[position];
      const text = quasi.value.cooked ?? '';
      return expression ? [text, ...knownParts(expression)] : [text];
    });
  }
  return isConcatenation(node) ? [...knownParts(node.left), ...knownParts(node.right)] : [null];
}

function fromAssembledString(path, index) {
  // The outermost template or concatenation knows the most, so it answers for its parts.
  if (isConcatenation(path.parent) || path.parent.type === 'TemplateLiteral') return [];
  const parts = knownParts(path.node);
  const known = parts.filter((part) => part !== null).join('');
  if (known.replace(/[^A-Za-z0-9]/g, '').length < MIN_KNOWN_CHARACTERS) return [];
  return index.idsMatching(parts).map(asDynamic('id assembled at runtime'));
}

function fromTemplate(path, index) {
  const texts = path.node.quasis.map((quasi) => quasi.value.cooked ?? '');
  if (isPlainTemplate(path.node)) return fromText(texts[0], path, index);
  const embedded = texts
    .filter((text) => !/\s/.test(text))
    .flatMap((text) => index.idsWithin(text))
    .map(asDynamic('id inside a longer string'));
  return [...embedded, ...fromAssembledString(path, index)];
}

function fromConcatenation(path, index) {
  return isConcatenation(path.node) ? fromAssembledString(path, index) : [];
}

function functionName({ node, parent }) {
  return nameOf(node.id) ?? nameOf(node.key) ?? nameOf(parent?.id) ?? nameOf(parent?.key) ?? nameOf(parent?.left);
}

/** `isEnabled(id) { return client.variation(id) }` is safe: the callers of isEnabled are checked. */
function isForwardedParameter(path, index) {
  if (path.node.type !== 'Identifier') return false;
  const binding = path.scope.getBinding(path.node.name);
  return binding?.kind === 'param' && index.accessors.has(functionName(binding.scope.path));
}

/** Judges the key given to a flag accessor, where not knowing the key means it could be any flag. */
function fromLookupKey(path, index) {
  if (!path.node || isLiteral(path.node)) return [];
  const { confident, value } = path.evaluate();
  if (confident) return index.has(value) ? [asDynamic('id read from a variable')(value)] : [];
  const values = valuesFromLocalCollection(path);
  if (values) return values.filter((item) => index.has(item)).map(asDynamic('id read from a local collection'));
  if (isForwardedParameter(path, index)) return [];
  return index.idsMatching(knownParts(path.node)).map(asDynamic('unknown key in a flag lookup'));
}

function fromCall(path, index) {
  const isLookup = index.accessors.has(nameOf(path.node.callee)) && path.node.arguments.length > 0;
  return isLookup ? fromLookupKey(path.get('arguments.0'), index) : [];
}

function fromPropertyName(name, isDirect, index) {
  const exact = index.has(name) ? [isDirect ? asStatic(name) : asDynamic('id bound to a variable')(name)] : [];
  return [...exact, ...index.idsForAlias(name).map(asDynamic('camelCase alias'))];
}

function fromMember(path, index) {
  const { object, property, computed } = path.node;
  if (!computed) return fromPropertyName(property.name, true, index);
  return index.accessors.has(nameOf(object)) ? fromLookupKey(path.get('property'), index) : [];
}

function fromObjectProperty(path, index) {
  const { key, computed } = path.node;
  if (computed || key.type !== 'Identifier') return [];
  return fromPropertyName(key.name, !inObjectPattern(path), index);
}

const FINDERS = {
  StringLiteral: fromString,
  TemplateLiteral: fromTemplate,
  BinaryExpression: fromConcatenation,
  CallExpression: fromCall,
  OptionalCallExpression: fromCall,
  MemberExpression: fromMember,
  OptionalMemberExpression: fromMember,
  ObjectProperty: fromObjectProperty,
};

/** @returns {{ id: string, kind: 'static' | 'dynamic', via: string, line: number }[]} */
export function findReferences(path, index) {
  const find = FINDERS[path.node.type];
  if (!find) return [];
  const line = path.node.loc.start.line;
  return find(path, index).map((reference) => ({ ...reference, line }));
}
