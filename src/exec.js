import { spawnSync } from 'node:child_process';

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export const ANY_EXIT_CODE = 'any';

export class CommandError extends Error {
  constructor(command, args, detail) {
    super(`${command} ${args.join(' ')} failed: ${detail}`);
    this.name = 'CommandError';
  }
}

/**
 * Runs a program without a shell. Throws unless it exits with one of `allowExitCodes`.
 * A variable set to undefined in `env` is withheld from the program.
 */
export function run(command, args, { cwd, env = {}, timeoutMs = 120_000, allowExitCodes = [0] } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (result.error) {
    throw new CommandError(command, args, result.error.message);
  }
  if (allowExitCodes !== ANY_EXIT_CODE && !allowExitCodes.includes(result.status)) {
    throw new CommandError(command, args, result.stderr.trim() || `exit code ${result.status}`);
  }
  return { stdout: result.stdout, stderr: result.stderr, exitCode: result.status };
}
