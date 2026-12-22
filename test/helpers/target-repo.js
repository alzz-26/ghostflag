import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { run } from '../../src/exec.js';
import { createGit } from '../../src/repo/git.js';

export function createTempDir() {
  const path = mkdtempSync(join(tmpdir(), 'ghostflag-'));
  return { path, remove: () => rmSync(path, { recursive: true, force: true, maxRetries: 5 }) };
}

/** A real clone with a real (bare, local) origin whose main branch holds `files`. */
export function createTargetRepo(files) {
  const temp = createTempDir();
  const cwd = join(temp.path, 'clone');
  const raw = (...args) => run('git', args, { cwd }).stdout.trim();

  const write = (contents) => {
    for (const [file, text] of Object.entries(contents)) {
      const path = join(cwd, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, typeof text === 'string' ? text : JSON.stringify(text, null, 2));
    }
  };
  const commit = (message) => {
    raw('add', '--all');
    raw('commit', '--quiet', '-m', message);
    return raw('rev-parse', 'HEAD');
  };

  run('git', ['init', '--quiet', '--bare', '-b', 'main', join(temp.path, 'origin.git')]);
  run('git', ['clone', '--quiet', join(temp.path, 'origin.git'), cwd]);
  raw('config', 'user.name', 'GhostFlag Test');
  raw('config', 'user.email', 'ghostflag@example.test');
  raw('config', 'commit.gpgsign', 'false');
  raw('config', 'core.autocrlf', 'false');
  raw('checkout', '--quiet', '-B', 'main');
  write(files);
  commit('initial');
  raw('push', '--quiet', 'origin', 'main');

  return { cwd, git: createGit({ cwd }), raw, write, commit, remove: temp.remove };
}
