const BRANCHING = new Set([
  'IfStatement',
  'ConditionalExpression',
  'LogicalExpression',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'CatchClause',
]);

const NESTING = new Set([
  'IfStatement',
  'ConditionalExpression',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'SwitchStatement',
  'TryStatement',
]);

function addsBranch({ node }) {
  return BRANCHING.has(node.type) || (node.type === 'SwitchCase' && node.test !== null);
}

function addsNesting(path) {
  const isElseIf = path.node.type === 'IfStatement' && path.key === 'alternate';
  return NESTING.has(path.node.type) && !isElseIf;
}

/** Tracks one file's cyclomatic complexity and deepest control-flow nesting during a traversal. */
export function createMetrics() {
  let complexity = 1;
  let depth = 0;
  let maxNesting = 0;
  return {
    enter(path) {
      if (addsBranch(path)) complexity += 1;
      if (addsNesting(path)) depth += 1;
      maxNesting = Math.max(maxNesting, depth);
    },
    exit(path) {
      if (addsNesting(path)) depth -= 1;
    },
    result: () => ({ complexity, maxNesting }),
  };
}
