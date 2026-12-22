import { stripVTControlCharacters } from 'node:util';
import { ANY_EXIT_CODE, run } from '../exec.js';

// Vitest and Jest both print "FAIL <file>", Vitest with an optional |project| name in between.
const FAILED_FILE = /^\s*FAIL\s+(?:\|[^|\n]+\|\s+)?(\S+\.[cm]?[jt]sx?)(?=\s|$)/gm;
const TAIL_LENGTH = 1500;
// The target's tests are not trusted with GhostFlag's credentials.
const WITHHELD = { GITHUB_TOKEN: undefined, SONAR_TOKEN: undefined };

export function parseFailedFiles(output) {
  const files = Array.from(output.matchAll(FAILED_FILE), ([, file]) => file.replaceAll('\\', '/'));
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
