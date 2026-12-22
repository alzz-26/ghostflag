import { join } from 'node:path';
import { run } from './exec.js';

const PROBE_TIMEOUT_MS = 20_000;
// `ps -o lstart=` prints a fixed-width date such as "Tue Dec 22 02:00:00 2026".
const LSTART_WIDTH = 24;

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return error.code === 'EPERM';
  }
}

function toMillis(text) {
  const millis = Date.parse(text);
  return Number.isNaN(millis) ? null : millis;
}

export function parseWindowsProcess(stdout) {
  if (!stdout.trim()) return null;
  const { Name, CommandLine, StartedAt } = JSON.parse(stdout);
  return { name: Name ?? '', commandLine: CommandLine ?? '', startedAtMs: toMillis(StartedAt) };
}

export function parsePosixProcess(stdout) {
  const line = stdout.trim();
  if (!line) return null;
  const commandLine = line.slice(LSTART_WIDTH).trim();
  return {
    name: commandLine.split(' ')[0].split('/').at(-1),
    commandLine,
    startedAtMs: toMillis(`${line.slice(0, LSTART_WIDTH)} UTC`),
  };
}

function describeWindows(pid) {
  const powershell = join(
    process.env.SystemRoot ?? String.raw`C:\Windows`,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$process = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'`,
    "$startedAt = @{ Name = 'StartedAt'; Expression = { $_.CreationDate.ToUniversalTime().ToString('o') } }",
    'if ($process) { $process | Select-Object Name, CommandLine, $startedAt | ConvertTo-Json -Compress }',
  ].join('\n');
  const args = ['-NoProfile', '-NonInteractive', '-Command', script];
  return parseWindowsProcess(run(powershell, args, { timeoutMs: PROBE_TIMEOUT_MS }).stdout);
}

function describePosix(pid) {
  const { stdout } = run('/bin/ps', ['-p', String(pid), '-o', 'lstart=,args='], {
    env: { LC_ALL: 'C', TZ: 'UTC' },
    timeoutMs: PROBE_TIMEOUT_MS,
    allowExitCodes: [0, 1],
  });
  return parsePosixProcess(stdout);
}

/** `describe` returns null when the process is gone and throws when the OS cannot be asked. */
export const systemProbe = {
  isAlive,
  describe: process.platform === 'win32' ? describeWindows : describePosix,
};
