import {
  CommandSubagentRunner,
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile,
} from '@future-agi/omega-core';

// Fixed, so that a restarted process recognises the sessions its predecessor left behind.
const SUPERVISOR_ID = 'ghostflag';
// Tirion exits with this code when its model provider cannot be reached.
const CONNECTION_LOST = 75;
const GRACE_MS = 60_000;
const DETAIL_LENGTH = 500;
// Tirion reports this code when its own --timeout expires.
const TERMINATED = 143;
// What Tirion needs to find its settings and sign-in. GitHub and Sonar tokens stay out.
const PASSED_VARIABLES = ['APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PATHEXT', 'COMSPEC', 'XDG_CONFIG_HOME'];
const TIRION_VARIABLE = /^TIRION_/i;
// These are settings of GhostFlag, which only share the prefix.
const GHOSTFLAG_VARIABLES = new Set(['TIRION_BIN', 'TIRION_TIMEOUT_MS', 'TIRION_PASS_ENV']);

/** The worker never got to do its job, so the flag deserves another try later. */
export class WorkerUnavailableError extends Error {
  constructor(detail) {
    super(`Tirion could not run: ${detail}`);
    this.name = 'WorkerUnavailableError';
  }
}

function tirionArguments(timeoutMs) {
  const seconds = String(Math.ceil(timeoutMs / 1000));
  // `--prompt -` reads the task from stdin, which has no length limit, unlike a Windows command line.
  // `--in-process` keeps the work out of Tirion's background service, which would survive GhostFlag.
  const isolation = ['--in-process', '--no-memory-auto-save'];
  return ['--prompt', '-', '--access', 'workspace', '--quiet', ...isolation, '--timeout', seconds];
}

function pickEnvironment(source, passEnv) {
  const own = Object.keys(source).filter((name) => TIRION_VARIABLE.test(name) && !GHOSTFLAG_VARIABLES.has(name));
  const names = [...PASSED_VARIABLES, ...own, ...passEnv];
  return Object.fromEntries(names.filter((name) => source[name]).map((name) => [name, source[name]]));
}

/** Picks the line that says what went wrong out of Tirion's warnings and hints. */
function summarizeOutput({ stdout, stderr }) {
  const lines = (stderr.trim() || stdout.trim()).split('\n').map((line) => line.trim());
  const line = lines.find((item) => item.startsWith('error:')) ?? lines.at(-1);
  return line.slice(0, DETAIL_LENGTH);
}

function toOutcome({ status, result, error }) {
  if (!result) throw new WorkerUnavailableError(error ?? status);
  if (result.cancelled) throw new WorkerUnavailableError('the night shift was stopped');
  if (result.exitCode === CONNECTION_LOST) throw new WorkerUnavailableError('its model provider was unreachable');
  const output = summarizeOutput(result);
  // Omega reports a program it could not start as a failed run with this message.
  if (/^spawn .* E[A-Z]+$/.test(output)) throw new WorkerUnavailableError(output);
  return {
    ok: status === 'succeeded',
    timedOut: result.timedOut || result.exitCode === TERMINATED,
    detail: `Tirion ${status} with exit code ${result.exitCode}: ${output}`,
  };
}

/** Runs `tirion --prompt` in the target repository as an Omega-supervised subagent. */
export function createTirionWorker({
  repoPath,
  sessionsPath,
  command = 'tirion',
  timeoutMs,
  args = tirionArguments(timeoutMs),
  passEnv = [],
  signal,
  env = process.env,
}) {
  const limitMs = timeoutMs + GRACE_MS;
  const supervisor = new SubagentSupervisor({
    supervisorId: SUPERVISOR_ID,
    runner: new CommandSubagentRunner({ defaultTimeoutMs: limitMs }),
    store: new FileSubagentSessionStore(sessionsPath),
  });
  const sandbox = new LocalSandbox({ mode: 'local', root: repoPath, inheritEnv: false, timeoutMs: limitMs });
  const profile = createShellSubagentProfile({
    id: 'tirion',
    name: 'Tirion',
    runtime: 'code-agent',
    command,
    args,
    env: pickEnvironment(env, passEnv),
    timeoutMs: limitMs,
  });

  return {
    /** @returns {Promise<{ ok: boolean, timedOut: boolean, detail: string }>} */
    async run(task) {
      const session = await supervisor.start({ task, profile, sandbox, signal });
      return toOutcome(await supervisor.wait(session.id));
    },
    /** Marks sessions as failed when the process that supervised them is gone. */
    sweep: () => supervisor.sweepStaleSessions('the supervising process ended'),
    async close() {
      supervisor.dispose();
      await sandbox.dispose();
    },
  };
}
