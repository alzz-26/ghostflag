import { stripVTControlCharacters } from 'node:util';
import { ANY_EXIT_CODE, run } from '../exec.js';

// Vitest and Jest both print "FAIL <file>", Vitest with an optional |project| name in between.
const SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/;
const TAIL_LENGTH = 1500;
// The target's tests are not trusted with GhostFlag's credentials.
const WITHHELD = { GITHUB_TOKEN: undefined, SONAR_TOKEN: undefined };

function extractFailedFile(rawLine) {
  const line = rawLine.trim();
  if (!line.startsWith('FAIL') || (line[4] !== ' ' && line[4] !== '\t')) return null;
  let rest = line.slice(4).trimStart();
  if (rest.startsWith('|')) {
    const closing = rest.indexOf('|', 1);
    if (closing === -1) return null;
    rest = rest.slice(closing + 1).trimStart();
  }
  const token = rest.split(/\s/, 1)[0] ?? '';
  return SOURCE_EXTENSION.test(token) ? token.replaceAll('\\', '/') : null;
}

export function parseFailedFiles(output) {
  const files = output.split('\n').map(extractFailedFile).filter(Boolean);
  return [...new Set(files)].sort((left, right) => left.localeCompare(right));
}

/** npm is a .cmd script on Windows, which only the command interpreter can start. */
function npmTestCommand() {
  if (process.platform !== 'win32') return ['npm', ['test']];
  return [process.env.ComSpec ?? String.raw`C:\Windows\System32\cmd.exe`, ['/d', '/s', '/c', 'npm test']];
}

/** Runs `npm test` in the target repository, directly from Node and outside the worker's sandbox. */
export function runTargetTests({ cwd, timeoutMs }) {
  const [command, args] = npmTestCommand();
  const { stdout, stderr, exitCode } = run(command, args, {
    cwd,
    timeoutMs,
    env: { ...WITHHELD, CI: '1', NO_COLOR: '1' },
    allowExitCodes: ANY_EXIT_CODE,
  });
  const output = stripVTControlCharacters(`${stdout}\n${stderr}`);
  return { passed: exitCode === 0, failedFiles: parseFailedFiles(output), tail: output.trim().slice(-TAIL_LENGTH) };
}
