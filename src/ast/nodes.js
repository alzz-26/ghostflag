export const CALLS = new Set(['CallExpression', 'OptionalCallExpression', 'NewExpression']);
export const MEMBERS = new Set(['MemberExpression', 'OptionalMemberExpression']);

/** The name of an identifier, or of the last property in a chain such as `client.flags.isEnabled`. */
export function nameOf(node) {
  if (node?.type === 'Identifier') return node.name;
  return MEMBERS.has(node?.type) && !node.computed ? nameOf(node.property) : null;
}
