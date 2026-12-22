import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyzeSource } from '../ast/analyze.js';
import { FlagIndex } from '../ast/flag-index.js';

const FLAGS_FILE = 'flags.json';
const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const CONFIG_FILE = /(?:\.ya?ml|\.json|(?:^|\/)\.env\.example)$|^\.github\/workflows\//i;

const byText = (left, right) => Number(left > right) - Number(left < right);
const byLocation = (left, right) => byText(left.file, right.file) || left.line - right.line;
const readText = (path) => readFileSync(path, 'utf8').replace(/^\uFEFF/, '');

/** Reads flags.json, which is either an array of flags or `{ "flags": [...] }`. */
export function loadFlags(repoPath) {
  const content = JSON.parse(readText(join(repoPath, FLAGS_FILE)));
  const flags = Array.isArray(content) ? content : content?.flags;
  if (!Array.isArray(flags)) {
    throw new TypeError(`${FLAGS_FILE} must hold an array of flags or an object with a "flags" array`);
  }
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

function isRegularFile(path) {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** A file that cannot be parsed cannot be cleaned safely, so every mention in it is dynamic. */
function mentionsInBrokenFile(code, index, error) {
  const via = `file could not be parsed: ${error.message}`;
  return index.ids
    .filter((id) => code.includes(id))
    .map((id) => ({ id, kind: 'dynamic', via, line: linesContaining(code, id)[0] ?? 1 }));
}

function scanCode(repoPath, file, index) {
  const code = readText(join(repoPath, file));
  try {
    return { file, ...analyzeSource(code, file, index) };
  } catch (error) {
    return { file, references: mentionsInBrokenFile(code, index, error), metrics: null };
  }
}

function linesContaining(text, id) {
  return text.split('\n').flatMap((line, position) => (line.includes(id) ? [position + 1] : []));
}

function collectReferences(id, kind, scans) {
  const unique = new Map();
  for (const { file, references } of scans) {
    for (const { line, via } of references.filter((item) => item.id === id && item.kind === kind)) {
      unique.set(`${file}:${line}`, { file, line, via });
    }
  }
  return [...unique.values()].sort(byLocation);
}

function measureBaseline(files, scans) {
  const metrics = scans.filter((scan) => scan.metrics && files.includes(scan.file)).map((scan) => scan.metrics);
  return {
    complexity: metrics.reduce((total, { complexity }) => total + complexity, 0),
    maxNesting: Math.max(0, ...metrics.map(({ maxNesting }) => maxNesting)),
  };
}

function describeFlag(definition, scans, configs) {
  const { id } = definition;
  const staticReferences = collectReferences(id, 'static', scans);
  const dynamicReferences = collectReferences(id, 'dynamic', scans);
  const nonJsReferences = configs.flatMap(({ file, text }) =>
    linesContaining(text, id).map((line) => ({ file, line })),
  );
  const files = [...new Set([...staticReferences, ...dynamicReferences].map(({ file }) => file))].sort(byText);
  return {
    id,
    definition,
    files,
    staticReferences,
    dynamicReferences,
    nonJsReferences,
    needsReview: nonJsReferences.length > 0,
    baseline: measureBaseline(files, scans),
  };
}

/**
 * Builds the Flag Manifest for a repository. Deterministic: no model is involved, and the same
 * files always give the same manifest.
 */
export function buildManifest({ repoPath, git, accessors }) {
  const flags = loadFlags(repoPath);
  const index = new FlagIndex(flags.map(({ id }) => id), accessors);
  const files = git
    .listFiles()
    .filter((file) => file !== FLAGS_FILE && isRegularFile(join(repoPath, file)))
    .sort(byText);

  const isCode = (file) => CODE_FILE.test(file);
  const scans = files.filter(isCode).map((file) => scanCode(repoPath, file, index));
  const configs = files
    .filter((file) => !isCode(file) && CONFIG_FILE.test(file))
    .map((file) => ({ file, text: readText(join(repoPath, file)) }));

  return flags
    .map((definition) => describeFlag(definition, scans, configs))
    .sort((left, right) => byText(left.id, right.id));
}
