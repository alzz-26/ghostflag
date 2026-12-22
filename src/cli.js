import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from './config.js';
import { rebuildReport, runNightShift } from './night-shift.js';

const USAGE = `Usage: npm start -- [options]

  --once    run a single tick instead of a whole night
  --report  rebuild the morning report from the database and exit
  --help    show this text`;

function readOptions() {
  const flag = { type: 'boolean', default: false };
  return parseArgs({ options: { once: flag, report: flag, help: flag } }).values;
}

/** The first Ctrl+C stops the night cleanly. A second one ends the process at once. */
function stopOnSignal() {
  const controller = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => controller.abort());
  return controller.signal;
}

async function main() {
  const { once, report, help } = readOptions();
  const home = process.cwd();
  if (help) {
    console.log(USAGE);
    return;
  }
  if (report) {
    rebuildReport(home);
    return;
  }
  const envFile = join(home, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  await runNightShift({ config: loadConfig(), home, signal: stopOnSignal(), once, print: console.log });
}

try {
  await main();
} catch (error) {
  console.error(`GhostFlag stopped: ${error.message}`);
  process.exitCode = 1;
}
