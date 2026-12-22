import { describe, expect, it } from 'vitest';
import { classify } from '../src/agents/classifier.js';

const AT = { file: 'src/app.js', line: 3 };

function entry({ id = 'new-checkout', definition = {}, ...scan } = {}) {
  return {
    id,
    definition: {
      id,
      type: 'release',
      rollouts: { dev: 100, staging: 100, prod: 100 },
      daysSinceLastChange: 45,
      targetingRules: [],
      overrides: [],
      ...definition,
    },
    files: ['src/app.js'],
    staticReferences: [AT],
    dynamicReferences: [],
    nonJsReferences: [],
    baseline: { complexity: 4, maxNesting: 1 },
    ...scan,
  };
}

function rulesBroken(overrides) {
  const { queue, ledger } = classify([entry(overrides)]);
  expect(queue).toEqual([]);
  return ledger[0].violations.map(({ rule }) => rule);
}

describe('approval', () => {
  it.each([100, 0])('approves a flag that passes all five rules at %i%%', (rollout) => {
    const rollouts = { dev: rollout, staging: rollout, prod: rollout };
    const { queue, ledger } = classify([entry({ definition: { rollouts } })]);
    expect(ledger).toEqual([]);
    expect(queue).toMatchObject([{ id: 'new-checkout', rollout }]);
  });

  it.each([100, 0])('reads rollouts from "environments" at %i%%', (rollout) => {
    const environments = { dev: rollout, staging: rollout, prod: rollout };
    const { queue, ledger } = classify([entry({ definition: { environments, rollouts: undefined } })]);
    expect(ledger).toEqual([]);
    expect(queue).toMatchObject([{ id: 'new-checkout', rollout }]);
  });
});

describe('R1: release type', () => {
  it.each([undefined, null, 'experiment', 'ops', 'Release'])('refuses type %s', (type) => {
    expect(rulesBroken({ definition: { type } })).toEqual(['R1']);
  });
});

describe('R2: settled rollouts', () => {
  it.each([
    ['uneven', { dev: 100, staging: 100, prod: 50 }],
    ['opposite', { dev: 100, staging: 100, prod: 0 }],
    ['equal but partial', { dev: 50, staging: 50, prod: 50 }],
    ['incomplete', { dev: 100, staging: 100 }],
    ['textual', { dev: '100', staging: '100', prod: '100' }],
    ['missing', undefined],
    ['null', null],
  ])('refuses %s rollouts', (_, rollouts) => {
    expect(rulesBroken({ definition: { rollouts } })).toEqual(['R2']);
    expect(rulesBroken({ definition: { environments: rollouts, rollouts: undefined } })).toEqual(['R2']);
  });

  it('trusts "environments" over "rollouts" when a flag has both', () => {
    const environments = { dev: 100, staging: 0, prod: 100 };
    expect(rulesBroken({ definition: { environments } })).toEqual(['R2']);
    expect(rulesBroken({ definition: { environments: {} } })).toEqual(['R2']);
  });
});

describe('R3: age', () => {
  it('approves exactly 30 days', () => {
    expect(classify([entry({ definition: { daysSinceLastChange: 30 } })]).queue).toHaveLength(1);
  });

  it.each([29, 29.9, -1, undefined, null, '45', Number.NaN])('refuses %s days', (daysSinceLastChange) => {
    expect(rulesBroken({ definition: { daysSinceLastChange } })).toEqual(['R3']);
  });
});

describe('R4: no targeting', () => {
  it.each([
    ['targeting rules', { targetingRules: [{ country: 'IN' }] }],
    ['overrides', { overrides: [{ user: 'qa' }] }],
    ['missing targetingRules', { targetingRules: undefined }],
    ['missing overrides', { overrides: undefined }],
    ['an empty object instead of an array', { overrides: {} }],
  ])('refuses %s', (_, definition) => {
    expect(rulesBroken({ definition })).toEqual(['R4']);
  });
});

describe('R5: static references only', () => {
  it.each([
    ['a dynamic reference', { dynamicReferences: [AT] }],
    ['a non-JS reference', { nonJsReferences: [{ file: 'deploy.yml', line: 9 }] }],
    ['no reference at all', { staticReferences: [] }],
  ])('refuses %s', (_, scan) => {
    expect(rulesBroken(scan)).toEqual(['R5']);
  });

  it('names the locations in the ledger', () => {
    const nonJsReferences = [{ file: 'deploy.yml', line: 9 }];
    const { ledger } = classify([entry({ dynamicReferences: [AT], nonJsReferences })]);
    expect(ledger[0].reason).toBe('R5: dynamic references at src/app.js:3; non-JS references at deploy.yml:9');
  });
});

describe('output', () => {
  it('records every rule a flag breaks, in rule order', () => {
    const definition = { type: undefined, rollouts: {}, daysSinceLastChange: 1, targetingRules: null };
    expect(rulesBroken({ definition, staticReferences: [] })).toEqual(['R1', 'R2', 'R3', 'R4', 'R5']);
  });

  it('sorts the queue and the ledger by id whatever the input order', () => {
    const refused = { type: 'ops' };
    const manifest = [
      entry({ id: 'b' }),
      entry({ id: 'z', definition: refused }),
      entry({ id: 'a' }),
      entry({ id: 'B' }),
      entry({ id: 'y', definition: refused }),
      entry({ id: 'a-1' }),
    ];
    const forward = classify(manifest);
    expect(forward.queue.map(({ id }) => id)).toEqual(['B', 'a', 'a-1', 'b']);
    expect(forward.ledger.map(({ flagId }) => flagId)).toEqual(['y', 'z']);
    expect(classify([...manifest].reverse())).toEqual(forward);
  });
});
