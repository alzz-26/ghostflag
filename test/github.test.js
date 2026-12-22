import { describe, expect, it, vi } from 'vitest';
import { createGitHub } from '../src/repo/github.js';

const pull = (number, ref, fields = {}) => ({
  number,
  state: 'open',
  merged_at: null,
  head: { ref, sha: `sha-${number}` },
  ...fields,
});

function setup(payload, status = 200) {
  const fetch = vi.fn(async () => Response.json(payload, { status }));
  return { fetch, github: createGitHub({ repository: 'acme/shop', token: 'test-token', fetch }) };
}

describe('createGitHub', () => {
  it('lists pull requests in every state and drops those from other branches', async () => {
    const { fetch, github } = setup([
      pull(3, 'ghostflag/a'),
      pull(2, 'someone/else'),
      pull(1, 'ghostflag/a', { state: 'closed', merged_at: '2026-12-01T00:00:00Z' }),
    ]);
    expect(await github.findPullRequests('ghostflag/a')).toEqual([
      { number: 3, isOpen: true, isMerged: false, headSha: 'sha-3' },
      { number: 1, isOpen: false, isMerged: true, headSha: 'sha-1' },
    ]);
    const url = new URL(fetch.mock.calls[0][0]);
    expect(url.pathname).toBe('/repos/acme/shop/pulls');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ head: 'acme:ghostflag/a', state: 'all' });
  });

  it('creates a pull request', async () => {
    const { fetch, github } = setup(pull(7, 'ghostflag/a'), 201);
    const request = { branch: 'ghostflag/a', baseBranch: 'main', title: 'title', body: 'body' };
    expect(await github.createPullRequest(request)).toMatchObject({ number: 7, isOpen: true });
    const [, options] = fetch.mock.calls[0];
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({ head: 'ghostflag/a', base: 'main', title: 'title', body: 'body' });
  });

  it('fails loudly on an error response', async () => {
    const { github } = setup({ message: 'Bad credentials' }, 401);
    await expect(github.findPullRequests('ghostflag/a')).rejects.toThrow(/401.*Bad credentials/);
  });

  it('rejects missing settings', () => {
    expect(() => createGitHub({ repository: null, token: 'test-token' })).toThrow('GITHUB_REPOSITORY');
    expect(() => createGitHub({ repository: 'acme/shop', token: null })).toThrow('GITHUB_TOKEN');
  });
});
