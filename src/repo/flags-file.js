import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FLAGS_FILE = 'flags.json';

export const readText = (path) => readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
const toLf = (text) => text.replaceAll('\r\n', '\n');

function listOf(content) {
  const flags = Array.isArray(content) ? content : content?.flags;
  if (!Array.isArray(flags)) {
    throw new TypeError(`${FLAGS_FILE} must hold an array of flags or an object with a "flags" array`);
  }
  return flags;
}

/** Reads flags.json, which is either an array of flags or `{ "flags": [...] }`. */
export function loadFlags(repoPath) {
  const flags = listOf(JSON.parse(readText(join(repoPath, FLAGS_FILE))));
  const seen = new Set();
  for (const flag of flags) {
    if (typeof flag?.id !== 'string' || flag.id.trim() === '') {
      throw new TypeError(`${FLAGS_FILE} contains a flag without a string id`);
    }
    if (seen.has(flag.id)) throw new TypeError(`${FLAGS_FILE} lists the flag "${flag.id}" twice`);
    seen.add(flag.id);
  }
  return flags;
}

/** Returns the text of flags.json without one flag. */
export function withoutFlag(text, flagId) {
  const content = JSON.parse(text.replace(/^\uFEFF/, ''));
  const kept = listOf(content).filter(({ id }) => id !== flagId);
  const next = Array.isArray(content) ? kept : { ...content, flags: kept };
  return `${JSON.stringify(next, null, 2)}\n`;
}

export function removeFlag(repoPath, flagId) {
  const path = join(repoPath, FLAGS_FILE);
  writeFileSync(path, withoutFlag(readText(path), flagId));
}

/** Whether flags.json differs from its base version by exactly the removal of one flag. */
export function isExactRemoval({ baseText, currentText, flagId }) {
  return toLf(currentText) === withoutFlag(baseText, flagId);
}
