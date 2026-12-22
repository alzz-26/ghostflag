const ENVIRONMENTS = ['dev', 'staging', 'prod'];
const SETTLED_ROLLOUTS = [0, 100];
const MIN_STALE_DAYS = 30;

const show = (value) => (value === undefined ? 'missing' : JSON.stringify(value));
const locate = (references) => references.map(({ file, line }) => `${file}:${line}`).join(', ');
const isEmptyArray = (value) => Array.isArray(value) && value.length === 0;
// flags.json may name the per-environment percentages either way.
const rolloutsOf = (definition) => definition.environments ?? definition.rollouts;

function checkType({ definition }) {
  return definition.type === 'release' ? null : `type must be "release", found ${show(definition.type)}`;
}

function checkRollouts({ definition }) {
  const rollouts = rolloutsOf(definition);
  const values = ENVIRONMENTS.map((environment) => rollouts?.[environment]);
  const settled = SETTLED_ROLLOUTS.some((rollout) => values.every((value) => value === rollout));
  if (settled) return null;
  const found = ENVIRONMENTS.map((environment, position) => `${environment}=${show(values[position])}`);
  return `dev, staging and prod rollouts must all be 100 or all be 0, found ${found.join(', ')}`;
}

function checkAge({ definition }) {
  const days = definition.daysSinceLastChange;
  const isStale = Number.isFinite(days) && days >= MIN_STALE_DAYS;
  return isStale ? null : `daysSinceLastChange must be at least ${MIN_STALE_DAYS}, found ${show(days)}`;
}

function checkTargeting({ definition }) {
  const problems = ['targetingRules', 'overrides']
    .filter((field) => !isEmptyArray(definition[field]))
    .map((field) => `${field} must be an empty array, found ${show(definition[field])}`);
  return problems.length > 0 ? problems.join('; ') : null;
}

function checkReferences({ staticReferences, dynamicReferences, nonJsReferences }) {
  const problems = [];
  if (staticReferences.length + dynamicReferences.length === 0) {
    problems.push('no code references found, so static usage cannot be confirmed');
  }
  if (dynamicReferences.length > 0) {
    problems.push(`dynamic references at ${locate(dynamicReferences)}`);
  }
  if (nonJsReferences.length > 0) {
    problems.push(`non-JS references at ${locate(nonJsReferences)}`);
  }
  return problems.length > 0 ? problems.join('; ') : null;
}

const RULES = [
  ['R1', checkType],
  ['R2', checkRollouts],
  ['R3', checkAge],
  ['R4', checkTargeting],
  ['R5', checkReferences],
];

function findViolations(entry) {
  return RULES.flatMap(([rule, check]) => {
    const detail = check(entry);
    return detail === null ? [] : [{ rule, detail }];
  });
}

/**
 * Splits a Flag Manifest into the cleanup queue and the Refusal Ledger. A flag is approved only
 * when all five rules pass; the ledger names every rule a refused flag broke.
 */
export function classify(manifest) {
  const queue = [];
  const ledger = [];
  // Compares code units rather than using localeCompare, whose order depends on the machine's locale.
  const ordered = [...manifest].sort((left, right) => Number(left.id > right.id) - Number(left.id < right.id));
  for (const entry of ordered) {
    const violations = findViolations(entry);
    if (violations.length === 0) {
      const rollout = rolloutsOf(entry.definition).prod;
      queue.push({ ...entry, rollout, winningValue: entry.definition.winningValue ?? rollout === 100 });
    } else {
      const reason = violations.map(({ rule, detail }) => `${rule}: ${detail}`).join(' | ');
      ledger.push({ flagId: entry.id, violations, reason });
    }
  }
  return { queue, ledger };
}
