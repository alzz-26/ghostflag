import { describe, expect, it } from 'vitest';
import { analyzeSource } from '../src/ast/analyze.js';
import { FlagIndex } from '../src/ast/flag-index.js';

const index = new FlagIndex(['new-checkout', 'old-search'], ['isEnabled', 'variation', 'flags']);

function find(code, file = 'app.js') {
  return analyzeSource(code, file, index).references.map(({ id, kind }) => `${id} ${kind}`);
}

describe('static references', () => {
  it.each([
    ['a call argument', "isEnabled('new-checkout')"],
    ['a plain template argument', 'isEnabled(`new-checkout`)'],
    ['a computed member', "flags['new-checkout']"],
    ['an object key', "const defaults = { 'new-checkout': true }"],
    ['a JSX attribute', 'const view = <Flag name="new-checkout" />'],
    ['a JSX expression attribute', "const view = <Flag name={'new-checkout'} />"],
  ])('accepts %s', (_, code) => {
    expect(find(code)).toEqual(['new-checkout static']);
  });

  it('accepts a TypeScript literal type and a type-cast file', () => {
    const code = "type Name = 'new-checkout';\nconst value = <string>input;";
    expect(find(code, 'types.ts')).toEqual(['new-checkout static']);
  });

  it('accepts a direct property whose name is the id', () => {
    const single = new FlagIndex(['darkMode'], ['isEnabled']);
    expect(analyzeSource('if (config.darkMode) run();', 'a.js', single).references).toMatchObject([
      { id: 'darkMode', kind: 'static', line: 1 },
    ]);
  });
});

describe('dynamic references', () => {
  it.each([
    ['a template with a known prefix', 'isEnabled(`new-${name}`)'],
    ['a concatenation', "isEnabled('new-' + name)"],
    ['a template outside a lookup', 'const key = `new-${name}`'],
    ['an id stored in a variable', "const names = ['new-checkout']"],
    ['an id inside a URL', "fetch('/api/flags/new-checkout')"],
    ['an id inside a URL template', 'fetch(`/api/new-checkout/${user}`)'],
    ['a camelCase alias', 'if (config.newCheckout) run()'],
    ['a destructured alias', 'const { newCheckout } = useFlags()'],
  ])('reports %s', (_, code) => {
    const found = find(code);
    expect(found).toContain('new-checkout dynamic');
    expect(found).not.toContain('old-search dynamic');
  });

  it('reports both the constant and its use when a lookup goes through a variable', () => {
    const code = "const KEY = 'new-checkout';\nisEnabled(KEY);";
    expect(find(code)).toEqual(['new-checkout dynamic', 'new-checkout dynamic']);
  });

  it.each([
    ['a call', 'isEnabled(name)'],
    ['an optional call', 'client?.isEnabled(name)'],
    ['a member', 'const on = flags[name]'],
  ])('blames every flag when %s looks up an unknown key', (_, code) => {
    expect(find(code)).toEqual(['new-checkout dynamic', 'old-search dynamic']);
  });
});

describe('lookups through a local collection', () => {
  const MAP = "const T = new Map([['a', 'new-checkout'], ['b', 'other']]);";
  const OBJECT = "const T = { a: 'new-checkout', b: 'other' };";
  const ARRAY = "const T = ['new-checkout', 'other'];";

  it.each([
    ['a Map', `${MAP} const key = T.get(name); isEnabled(key);`],
    ['an object', `${OBJECT} const key = T[name]; isEnabled(key);`],
    ['an array', `${ARRAY} const key = T[position]; isEnabled(key);`],
    ['an array method', `${ARRAY} const key = T.at(position); isEnabled(key);`],
    ['a direct read', `${MAP} isEnabled(T.get(name));`],
    ['a flag object lookup', `${MAP} const key = T.get(name); const on = flags[key];`],
    ['a Map that is also checked with has', `${MAP} if (T.has(name)) isEnabled(T.get(name));`],
  ])('blames only the ids in %s', (_, code) => {
    // Once where the id is written in the collection, and once at the lookup.
    expect(find(code)).toEqual(['new-checkout dynamic', 'new-checkout dynamic']);
  });

  it('sees through TypeScript assertions and type queries', () => {
    const code = [
      "const T = { a: 'new-checkout' } as const;",
      'type Key = keyof typeof T;',
      'const key = T[name as Key]!;',
      'isEnabled(key);',
    ].join('\n');
    expect(find(code, 'app.ts')).toEqual(['new-checkout dynamic', 'new-checkout dynamic']);
  });

  it.each([
    ['an assignment', '(T[name] as string) = input;'],
    ['a method call', 'T.push!(input);'],
  ])('still blames every flag when %s adds to a collection through an assertion', (_, write) => {
    const code = `const T = ['new-checkout']; ${write} isEnabled(T[name]);`;
    expect(find(code, 'app.ts')).toContain('old-search dynamic');
  });

  it('blames nothing when the collection holds no flag ids', () => {
    expect(find("const T = { a: 'other' }; isEnabled(T[name]);")).toEqual([]);
  });

  it.each([
    ['a function parameter', 'function check(key) { return isEnabled(key); }'],
    ['a request value', 'const key = req.query.flag; isEnabled(key);'],
    ['an imported collection', "import { T } from './themes'; isEnabled(T.get(name));"],
    ['a collection parameter', 'function check(T) { const key = T.get(name); isEnabled(key); }'],
    ['a collection with an unknown value', 'const T = { a: input }; isEnabled(T[name]);'],
    ['a nested collection', "const T = { a: ['other'] }; isEnabled(T[name]);"],
    ['a Map built from unknown entries', 'const T = new Map(entries); isEnabled(T.get(name));'],
    ['a custom Map class', "class Map {} const T = new Map([['a', 'b']]); isEnabled(T.get(name));"],
    ['a reassigned key', `${MAP} let key = T.get(name); key = input; isEnabled(key);`],
    ['a reassigned collection', `let T = ['other']; T = input; isEnabled(T[0]);`],
    ['a Map that is added to', `${MAP} T.set('c', input); isEnabled(T.get(name));`],
    ['an array that is added to', `${ARRAY} T.push(input); isEnabled(T[position]);`],
    ['an object that is written to', `${OBJECT} T[name] = input; isEnabled(T[name]);`],
    ['an object written by destructuring', `${OBJECT} ({ x: T.c } = input); isEnabled(T[name]);`],
    ['an array written by destructuring', `${ARRAY} [T[0]] = input; isEnabled(T[position]);`],
    ['a collection passed to a function', `${MAP} extend(T); isEnabled(T.get(name));`],
    ['an exported collection', `export ${MAP} isEnabled(T.get(name));`],
  ])('still blames every flag for %s', (_, code) => {
    expect(find(code)).toEqual(expect.arrayContaining(['new-checkout dynamic', 'old-search dynamic']));
  });
});

describe('text that is not a reference', () => {
  it.each([
    ['a wrapper forwarding its own parameter', 'function isEnabled(name) { return client.variation(name); }'],
    ['an arrow wrapper', 'const isEnabled = (name) => flags[name];'],
    ['prose', "log('new-checkout is on')"],
    ['a longer id', "isEnabled('new-checkout-v2')"],
    ['a relative module path', "import view from './new-checkout'"],
    ['a comment', '// new-checkout'],
    ['an uninformative template', 'const key = `${a}-${b}`'],
    ['an unrelated call', 'render(name)'],
  ])('ignores %s', (_, code) => {
    expect(find(code)).toEqual([]);
  });
});

describe('complexity', () => {
  const measure = (code) => analyzeSource(code, 'app.js', index).metrics;

  it('scores straight-line code as 1 with no nesting', () => {
    expect(measure('run();')).toEqual({ complexity: 1, maxNesting: 0 });
  });

  it('counts branches and the deepest nesting', () => {
    expect(measure('for (const a of b) { if (a && c) { run(a ? 1 : 2); } }')).toEqual({
      complexity: 5,
      maxNesting: 3,
    });
  });

  it('does not treat else-if as deeper nesting, nor default as a branch', () => {
    expect(measure('if (a) x(); else if (b) y();')).toEqual({ complexity: 3, maxNesting: 1 });
    expect(measure('switch (a) { case 1: x(); break; default: y(); }')).toEqual({ complexity: 2, maxNesting: 1 });
  });
});
