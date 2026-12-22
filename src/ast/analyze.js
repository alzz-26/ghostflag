import { parse } from '@babel/parser';
import traverse from '@babel/traverse';
import { createMetrics } from './metrics.js';
import { findReferences } from './references.js';

function pluginsFor(file) {
  if (/\.tsx$/i.test(file)) return ['typescript', 'jsx', 'decorators-legacy'];
  // Plain .ts files may use `<Type>value` casts, which the JSX plugin would reject.
  if (/\.[cm]?ts$/i.test(file)) return ['typescript', 'decorators-legacy'];
  return ['jsx', 'decorators'];
}

/** Parses one source file. Throws on a syntax error. */
export function parseSource(code, file, options = {}) {
  return parse(code, { sourceType: 'unambiguous', sourceFilename: file, plugins: pluginsFor(file), ...options });
}

/** Parses one source file and returns its flag references and complexity. Throws on a syntax error. */
export function analyzeSource(code, file, index) {
  const metrics = createMetrics();
  const references = [];
  traverse(parseSource(code, file), {
    enter(path) {
      metrics.enter(path);
      references.push(...findReferences(path, index));
    },
    exit(path) {
      metrics.exit(path);
    },
  });
  return { references, metrics: metrics.result() };
}
