import { afterEach, describe, expect, it } from 'vitest';
import { buildManifest, findMentions, scanRepository } from '../src/agents/archaeologist.js';
import { createTargetRepo } from './helpers/target-repo.js';

let repo;
afterEach(() => repo?.remove());

function scan(files) {
  repo = createTargetRepo(files);
  return buildManifest({ repoPath: repo.cwd, git: repo.git, accessors: ['isEnabled'] });
}

describe('findMentions', () => {
  const mentions = (flagId, files) => {
    repo = createTargetRepo(files);
    const scan = scanRepository({ repoPath: repo.cwd, git: repo.git, accessors: ['isEnabled'], ids: [flagId] });
    return findMentions(scan, flagId).map(({ file, line }) => `${file}:${line}`);
  };

  it('finds a distinctive id in code, comments, titles and config', () => {
    const files = {
      'a.js': "// new-checkout\nisEnabled('new-checkout');\nit('works with new-checkout on');\nrun('new-checkout-v2');\n",
      'b.yml': 'flag: new-checkout\n',
    };
    expect(mentions('new-checkout', files)).toEqual(['a.js:1', 'a.js:2', 'a.js:3', 'b.yml:1']);
  });

  it('does not mistake an ordinary word for the flag of that name', () => {
    expect(mentions('search', { 'a.js': "// search\nsearch();\nisEnabled('search');\n" })).toEqual(['a.js:3']);
  });
});

describe('buildManifest', () => {
  it('lists files, lines, reference kinds and the baseline of each flag', () => {
    const manifest = scan({
      'flags.json': [{ id: 'new-checkout', type: 'release' }, { id: 'beta-banner' }],
      'src/cart.ts': "const x: number = 1;\nif (isEnabled('new-checkout')) {\n  run(x);\n}\n",
      'src/view.jsx': "export const View = () => (isEnabled('new-checkout') ? <New /> : <Old />);\n",
      'src/dynamic.js': 'isEnabled(`beta-${name}`);\n',
    });
    expect(manifest.map(({ id }) => id)).toEqual(['beta-banner', 'new-checkout']);
    expect(manifest[1]).toMatchObject({
      definition: { type: 'release' },
      files: ['src/cart.ts', 'src/view.jsx'],
      staticReferences: [
        { file: 'src/cart.ts', line: 2 },
        { file: 'src/view.jsx', line: 1 },
      ],
      dynamicReferences: [],
      nonJsReferences: [],
      needsReview: false,
      baseline: { complexity: 4, maxNesting: 1 },
    });
    expect(manifest[0].dynamicReferences).toMatchObject([{ file: 'src/dynamic.js', line: 1 }]);
  });

  it('finds mentions in every kind of config file but not in flags.json', () => {
    const [flag] = scan({
      'flags.json': { flags: [{ id: 'new-checkout' }] },
      '.env.example': 'FLAG=new-checkout\n',
      '.github/workflows/deploy.sh': 'echo\necho new-checkout\n',
      'config/app.json': '{ "flag": "new-checkout" }',
      'k8s/a.yml': 'flag: new-checkout\n',
      'k8s/b.yaml': 'flag: new-checkout\n',
      'README.md': 'new-checkout',
    });
    expect(flag.nonJsReferences).toEqual([
      { file: '.env.example', line: 1 },
      { file: '.github/workflows/deploy.sh', line: 2 },
      { file: 'config/app.json', line: 1 },
      { file: 'k8s/a.yml', line: 1 },
      { file: 'k8s/b.yaml', line: 1 },
    ]);
    expect(flag.needsReview).toBe(true);
  });

  it('skips ignored files and treats mentions in unparseable code as dynamic', () => {
    const [flag] = scan({
      '.gitignore': 'node_modules/\n',
      'flags.json': '\uFEFF[{ "id": "new-checkout" }]',
      'node_modules/sdk/index.js': "isEnabled('new-checkout');",
      'src/broken.js': "let = ;\nisEnabled('new-checkout');\n",
    });
    expect(flag.staticReferences).toEqual([]);
    expect(flag.dynamicReferences).toMatchObject([{ file: 'src/broken.js', line: 2 }]);
    expect(flag.dynamicReferences[0].via).toMatch(/could not be parsed/);
  });

  it.each([
    ['no flag list', {}, /array of flags/],
    ['a flag without an id', [{ type: 'release' }], /without a string id/],
    ['a repeated id', [{ id: 'a' }, { id: 'a' }], /twice/],
  ])('rejects a flags.json with %s', (_, flags, message) => {
    expect(() => scan({ 'flags.json': flags })).toThrow(message);
  });
});
