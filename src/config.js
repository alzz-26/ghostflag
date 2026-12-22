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

function parseList(value, fallback) {
  const items = (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : fallback;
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
  };
}
