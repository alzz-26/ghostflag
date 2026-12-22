const REQUEST_TIMEOUT_MS = 30_000;

function toPullRequest({ number, state, merged_at: mergedAt, head }) {
  return { number, isOpen: state === 'open', isMerged: Boolean(mergedAt), headSha: head.sha };
}

function toCheckRun({ name, status, conclusion, head_sha: headSha }) {
  return { name, status, conclusion, headSha };
}

/** The GitHub operations GhostFlag needs, bound to one `owner/name` repository. */
export function createGitHub({ repository, token, apiUrl = 'https://api.github.com', fetch = globalThis.fetch }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')) {
    throw new TypeError('GITHUB_REPOSITORY must look like owner/name');
  }
  if (!token) throw new TypeError('GITHUB_TOKEN is not set');
  const [owner] = repository.split('/');

  async function request(method, path, body) {
    const response = await fetch(`${apiUrl}/repos/${repository}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`GitHub ${method} ${path} returned ${response.status}: ${await response.text()}`);
    }
    return response.json();
  }

  return {
    /** Every pull request ever opened from `branch`, newest first. */
    async findPullRequests(branch) {
      const query = new URLSearchParams({ head: `${owner}:${branch}`, state: 'all', per_page: '100' });
      const pulls = await request('GET', `/pulls?${query}`);
      // GitHub ignores a head filter it cannot parse and returns everything, so check the branch again.
      return pulls.filter(({ head }) => head.ref === branch).map(toPullRequest);
    },
    async createPullRequest({ branch, baseBranch, title, body }) {
      return toPullRequest(await request('POST', '/pulls', { head: branch, base: baseBranch, title, body }));
    },
    async getPullRequest(number) {
      return toPullRequest(await request('GET', `/pulls/${number}`));
    },
    /** The newest run of each check on exactly this commit. */
    async listCheckRuns(sha) {
      const { check_runs: runs } = await request('GET', `/commits/${sha}/check-runs?per_page=100`);
      return runs.map(toCheckRun);
    },
    addLabels: (number, labels) => request('POST', `/issues/${number}/labels`, { labels }),
    /** GitHub refuses the merge when the head is no longer `headSha`. */
    mergePullRequest: ({ number, headSha }) =>
      request('PUT', `/pulls/${number}/merge`, { sha: headSha, merge_method: 'squash' }),
  };
}
