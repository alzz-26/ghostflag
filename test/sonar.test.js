import { describe, expect, it } from 'vitest';
import { createSonar } from '../src/repo/sonar.js';

const file = (path, complexity, lines) => ({
  path,
  measures: [
    { metric: 'cognitive_complexity', value: String(complexity) },
    { metric: 'ncloc', value: String(lines) },
  ],
});

function setup({ pullFiles = [], mainFiles = [] } = {}) {
  const requests = [];
  const answers = {
    'qualitygates/project_status': () => ({ projectStatus: { status: 'OK' } }),
    'issues/search': () => ({ total: 1, issues: [{ component: 'shop:src/a.js', line: 3, rule: 'js:S1', message: 'Fix' }] }),
    'measures/component': () => ({
      component: { measures: [{ metric: 'new_violations', periods: [{ index: 1, value: '1' }] }] },
    }),
    'measures/component_tree': (query) => {
      const files = query.has('pullRequest') ? pullFiles : mainFiles;
      const start = (Number(query.get('p')) - 1) * 500;
      return { paging: { total: files.length }, components: files.slice(start, start + 500) };
    },
  };
  const fetch = async (address, options) => {
    const url = new URL(address);
    requests.push({ url, options });
    return Response.json(answers[url.pathname.replace('/api/', '')](url.searchParams));
  };
  return { requests, sonar: createSonar({ projectKey: 'shop', token: 'secret', fetch }) };
}

describe('createSonar', () => {
  it('reads the gate, issues and new violations of the pull request', async () => {
    const { requests, sonar } = setup();
    expect(await sonar.inspectPullRequest(7, ['src/a.js'])).toMatchObject({
      gate: 'OK',
      issueCount: 1,
      issues: ['src/a.js:3 js:S1 Fix'],
      newViolations: 1,
      cognitiveComplexity: null,
    });
    expect(requests.every(({ url }) => url.searchParams.get('pullRequest') === '7')).toBe(true);
    expect(requests[0].options.headers.Authorization).toBe('Bearer secret');
  });

  it('compares only the manifest files that the pull request analysis covers', async () => {
    const unrelated = Array.from({ length: 500 }, (_, position) => file(`lib/${position}.js`, 9, 90));
    const { sonar } = setup({
      pullFiles: [file('src/a.js', 2, 20), file('flags.json', 0, 200)],
      mainFiles: [...unrelated, file('src/a.js', 5, 30), file('src/b.js', 7, 70)],
    });
    expect(await sonar.inspectPullRequest(7, ['src/a.js', 'src/b.js'])).toMatchObject({
      files: ['src/a.js'],
      cognitiveComplexity: { before: 5, after: 2 },
      ncloc: { before: 30, after: 20 },
    });
  });

  it('fails loudly on an error response and on a missing project key', async () => {
    const fetch = async () => new Response('no such project', { status: 404 });
    await expect(createSonar({ projectKey: 'x', fetch }).inspectPullRequest(1, [])).rejects.toThrow(/404/);
    expect(() => createSonar({ projectKey: null })).toThrow('SONAR_PROJECT_KEY');
  });
});
