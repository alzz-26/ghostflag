import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** Returns a function that appends timestamped lines to `<directory>/night-shift-<UTC date>.log`. */
export function createRunLog(directory, { now = () => new Date() } = {}) {
  mkdirSync(directory, { recursive: true });
  return (message) => {
    const timestamp = now().toISOString();
    const file = `night-shift-${timestamp.slice(0, 10)}.log`;
    appendFileSync(join(directory, file), `[${timestamp}] ${message}\n`);
  };
}
