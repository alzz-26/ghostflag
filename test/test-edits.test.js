import { describe, expect, it } from 'vitest';
import { findForbiddenTestEdits, isTestFile } from '../src/ast/test-edits.js';

const BEFORE = `import { forceFlag, resetFlags } from '../src/flags.js';

afterEach(resetFlags);

describe('price', () => {
  it('adds tax', () => {
    expect(price(100)).toBe(108);
  });

  it.each([[1, 2], [3, 4]])('doubles %i', (input, expected) => {
    expect(double(input)).toBe(expected);
  });

  it('uses tiers with new-price on', () => {
    forceFlag('new-price', true);
    expect(price(50)).toBe(54);
  });

  describe('with new-price off', () => {
    beforeEach(() => forceFlag('new-price', false));

    it('charges the old price', () => {
      expect(price(100)).toBe(120);
    });
  });
});
`;

const AFTER = `import { resetFlags } from '../src/flags.js';

afterEach(resetFlags);

describe('price', () => {
  it('adds tax', () => {
    expect(price(100)).toBe(108);
  });

  it.each([[1, 2], [3, 4]])('doubles %i', (input, expected) => {
    expect(double(input)).toBe(expected);
  });

  it('uses tiers', () => {
    expect(price(50)).toBe(54);
  });
});
`;

const check = (after, winningValue = true) =>
  findForbiddenTestEdits({ file: 'tests/price.test.js', before: BEFORE, after, flagId: 'new-price', winningValue });

describe('findForbiddenTestEdits', () => {
  it('allows deleting the losing branch, its imports, and mentions of the flag', () => {
    expect(check(AFTER)).toEqual([]);
  });

  it.each([
    ['a changed expectation', AFTER.replace('toBe(108)', 'toBe(120)')],
    ['a changed table row', AFTER.replace('[1, 2]', '[1, 3]')],
    ['a weakened matcher', AFTER.replace('toBe(108)', 'toBeDefined()')],
    ['a skipped test', AFTER.replace("it('adds tax'", "it.skip('adds tax'")],
    ['a changed test that had set the winning value', AFTER.replace('toBe(54)', 'toBe(60)')],
  ])('rejects %s, naming both the test and the new code', (_, after) => {
    const problems = check(after);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/must stay unchanged/);
    expect(problems[1]).toMatch(/may only lose code/);
  });

  it('rejects a new test', () => {
    expect(check(`${AFTER}\nit('is new', () => {});\n`)).toEqual([expect.stringMatching(/may only lose code/)]);
  });

  it('rejects deleting an assertion or a whole surviving test', () => {
    expect(check(AFTER.replace('expect(price(100)).toBe(108);', ''))).toEqual([expect.stringMatching(/adds tax/)]);
    expect(check('')).toHaveLength(3);
  });

  it('does not let a flag named with an ordinary word excuse edits to code using that word', () => {
    const before = "it('finds', () => {\n  expect(search('a')).toBe(1);\n});\n";
    const edit = (after) =>
      findForbiddenTestEdits({ file: 'a.test.js', before, after, flagId: 'search', winningValue: true });
    expect(edit('')).toHaveLength(1);
    expect(edit(before.replace('search(', 'lookup('))).toHaveLength(2);
  });

  it('protects the other tests when the flag loses as true', () => {
    const problems = check(AFTER, false);
    expect(problems).toEqual([expect.stringMatching(/charges the old price/)]);
  });
});

describe('isTestFile', () => {
  it.each([
    ['tests/a.js', true],
    ['src/a.spec.tsx', true],
    ['src/__tests__/a.js', true],
    ['src/contest/a.js', false],
    ['src/latest.js', false],
  ])('%s is %s', (file, expected) => {
    expect(isTestFile(file)).toBe(expected);
  });
});
