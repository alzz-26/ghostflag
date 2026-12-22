const REQUEST_TIMEOUT_MS = 30_000;
const PAGE_SIZE = 500;
const COMPLEXITY = 'cognitive_complexity';
const LINES = 'ncloc';
const NEW_ISSUES = 'new_violations';

/** Sonar puts "new code" metrics under a period and the others directly under value. */
function readMeasure(measures, metric) {
  const measure = measures.find((item) => item.metric === metric);
  const value = measure?.value ?? measure?.period?.value ?? measure?.periods?.[0]?.value;
  return value === undefined ? null : Number(value);
}

function describeIssue({ component, line, rule, message }) {
  const file = component.split(':').at(-1);
  return `${file}:${line ?? 1} ${rule} ${message}`;
}

function sum(files, metric) {
  return files.reduce((total, { measures }) => total + (readMeasure(measures, metric) ?? 0), 0);
}

/** The SonarQube Cloud queries GhostFlag needs, bound to one project. */
export function createSonar({ projectKey, token, hostUrl = 'https://sonarcloud.io', fetch = globalThis.fetch }) {
  if (!projectKey) throw new TypeError('SONAR_PROJECT_KEY is not set');
  // A public project can be read without a token.
  const headers = token ? { Authorization: `Bearer ${token}` } : {};

  async function get(path, parameters) {
    const response = await fetch(`${hostUrl}/api/${path}?${new URLSearchParams(parameters)}`, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Sonar ${path} returned ${response.status}: ${await response.text()}`);
    return response.json();
  }

  async function listFileMeasures(scope) {
    const files = [];
    let total = 0;
    let page = 0;
    do {
      page += 1;
      const result = await get('measures/component_tree', {
        component: projectKey,
        ...scope,
        metricKeys: `${COMPLEXITY},${LINES}`,
        qualifiers: 'FIL,UTS',
        ps: String(PAGE_SIZE),
        p: String(page),
      });
      files.push(...result.components);
      total = result.paging.total;
    } while (page * PAGE_SIZE < total);
    return files;
  }

  /**
   * Compares the same files in the pull request and on the main branch. Sonar analyses only the files
   * a pull request changes, so its project totals cannot be compared with those of the main branch.
   */
  async function compareFiles(pullRequest, paths) {
    const after = (await listFileMeasures({ pullRequest })).filter(({ path }) => paths.includes(path));
    if (after.length === 0) return { files: [], cognitiveComplexity: null, ncloc: null };
    const measured = new Set(after.map(({ path }) => path));
    const before = (await listFileMeasures({})).filter(({ path }) => measured.has(path));
    const compare = (metric) => ({ before: sum(before, metric), after: sum(after, metric) });
    return { files: [...measured], cognitiveComplexity: compare(COMPLEXITY), ncloc: compare(LINES) };
  }

  return {
    /** Reads the finished analysis of a pull request. `paths` are the files to compare with main. */
    async inspectPullRequest(number, paths) {
      const pullRequest = String(number);
      const gate = await get('qualitygates/project_status', { projectKey, pullRequest });
      const found = await get('issues/search', {
        componentKeys: projectKey,
        pullRequest,
        resolved: 'false',
        ps: '100',
      });
      const { component } = await get('measures/component', {
        component: projectKey,
        pullRequest,
        metricKeys: `${COMPLEXITY},${LINES},${NEW_ISSUES}`,
      });
      return {
        gate: gate.projectStatus.status,
        issueCount: found.total,
        issues: found.issues.map(describeIssue),
        newViolations: readMeasure(component.measures, NEW_ISSUES),
        ...(await compareFiles(pullRequest, paths)),
      };
    },
  };
}
