const DEFAULT_ACCESSORS = [
  'isEnabled',
  'isFeatureEnabled',
  'isFlagEnabled',
  'useFlag',
  'useFeatureFlag',
  'getFlag',
  'getFlagValue',
  'hasFeature',
  'variation',
  'boolVariation',
  'flags',
  'featureFlags',
];

export const MERGE_POLICY = Object.freeze({ PR_READY: 'pr-ready', AUTO_MERGE: 'auto-merge' });

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

function parseList(value, fallback) {
  const items = (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : fallback;
}

function parsePositive(env, name, fallback) {
  if (!env[name]) return fallback;
  const value = Number(env[name]);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, found "${env[name]}"`);
  }
  return value;
}

function parseMergePolicy(value) {
  const policy = value || MERGE_POLICY.PR_READY;
  const known = Object.values(MERGE_POLICY);
  if (!known.includes(policy)) {
    throw new Error(`MERGE_POLICY must be ${known.join(' or ')}, found "${policy}"`);
  }
  return policy;
}

export function loadConfig(env = process.env) {
  if (!env.TARGET_REPO_PATH) {
    throw new Error('TARGET_REPO_PATH is not set. Copy .env.example to .env and fill it in.');
  }
  return {
    targetRepoPath: env.TARGET_REPO_PATH,
    baseBranch: env.BASE_BRANCH || 'main',
    githubRepository: env.GITHUB_REPOSITORY || null,
    githubToken: env.GITHUB_TOKEN || null,
    accessors: parseList(env.FLAG_ACCESSORS, DEFAULT_ACCESSORS),
    gitBin: env.GIT_BIN || 'git',
    mergePolicy: parseMergePolicy(env.MERGE_POLICY),
    sonarHostUrl: env.SONAR_HOST_URL || 'https://sonarcloud.io',
    sonarProjectKey: env.SONAR_PROJECT_KEY || null,
    sonarToken: env.SONAR_TOKEN || null,
    sonarGateTimeoutMs: parsePositive(env, 'SONAR_GATE_TIMEOUT_MS', 10 * MINUTE_MS),
    sonarPollMs: parsePositive(env, 'SONAR_POLL_MS', 15_000),
    tirionBin: env.TIRION_BIN || 'tirion',
    tirionTimeoutMs: parsePositive(env, 'TIRION_TIMEOUT_MS', 20 * MINUTE_MS),
    tirionPassEnv: parseList(env.TIRION_PASS_ENV, []),
    testTimeoutMs: parsePositive(env, 'TEST_TIMEOUT_MS', 10 * MINUTE_MS),
    nightMs: parsePositive(env, 'NIGHT_SHIFT_HOURS', 8) * HOUR_MS,
    tickMs: parsePositive(env, 'TICK_INTERVAL_MINUTES', 15) * MINUTE_MS,
  };
}
