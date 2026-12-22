import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** Returns a function that appends timestamped lines to `<directory>/<UTC date>.log`. */
export function createRunLog(directory, { now = () => new Date() } = {}) {
  mkdirSync(directory, { recursive: true });
  return (message) => {
    const timestamp = now().toISOString();
    appendFileSync(join(directory, `${timestamp.slice(0, 10)}.log`), `[${timestamp}] ${message}\n`);
  };
}
