import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { analyzeSource } from '../ast/analyze.js';
import { FlagIndex, isDistinctiveId } from '../ast/flag-index.js';
import { FLAGS_FILE, loadFlags, readText } from '../repo/flags-file.js';

const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const CONFIG_FILE = /(?:\.ya?ml|\.json|(?:^|\/)\.env\.example)$|^\.github\/workflows\//i;

const byText = (left, right) => Number(left > right) - Number(left < right);
const byLocation = (left, right) => byText(left.file, right.file) || left.line - right.line;

function isRegularFile(path) {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function matchingLines(text, matches) {
  return text.split('\n').flatMap((line, position) => (matches(line) ? [position + 1] : []));
}

const linesContaining = (text, id) => matchingLines(text, (line) => line.includes(id));

/** A file that cannot be parsed cannot be cleaned safely, so every mention in it is dynamic. */
function mentionsInBrokenFile(code, index, error) {
  const via = `file could not be parsed: ${error.message}`;
  return index.ids
    .filter((id) => code.includes(id))
    .map((id) => ({ id, kind: 'dynamic', via, line: linesContaining(code, id)[0] ?? 1 }));
}

function scanCode(repoPath, file, index) {
  const text = readText(join(repoPath, file));
  try {
    return { file, text, ...analyzeSource(text, file, index) };
  } catch (error) {
    return { file, text, references: mentionsInBrokenFile(text, index, error), metrics: null };
  }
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

/** Adds up the complexity of the named files, skipping any that are gone or cannot be parsed. */
export function measureFiles({ scans }, files) {
  const metrics = scans.filter((scan) => scan.metrics && files.includes(scan.file)).map((scan) => scan.metrics);
  return {
    complexity: metrics.reduce((total, { complexity }) => total + complexity, 0),
    maxNesting: Math.max(0, ...metrics.map(({ maxNesting }) => maxNesting)),
  };
}

function describeFlag(definition, scan) {
  const { id } = definition;
  const staticReferences = collectReferences(id, 'static', scan.scans);
  const dynamicReferences = collectReferences(id, 'dynamic', scan.scans);
  const nonJsReferences = scan.configs.flatMap(({ file, text }) =>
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
    baseline: measureFiles(scan, files),
  };
}

/** Parses every code file and reads every config file, looking for the given flag ids. */
export function scanRepository({ repoPath, git, accessors, ids }) {
  const index = new FlagIndex(ids, accessors);
  const files = git
    .listFiles()
    .filter((file) => file !== FLAGS_FILE && isRegularFile(join(repoPath, file)))
    .sort(byText);
  const isCode = (file) => CODE_FILE.test(file);
  return {
    index,
    scans: files.filter(isCode).map((file) => scanCode(repoPath, file, index)),
    configs: files
      .filter((file) => !isCode(file) && CONFIG_FILE.test(file))
      .map((file) => ({ file, text: readText(join(repoPath, file)) })),
  };
}

/**
 * Every place a flag is still referenced. An id that cannot be an ordinary word, such as FLAG_1 or
 * new-checkout, must also be gone from comments and test titles.
 */
export function findMentions({ index, scans, configs }, flagId) {
  const isDistinctive = isDistinctiveId(flagId);
  const inCode = scans.flatMap(({ file, text, references }) => {
    const named = isDistinctive ? matchingLines(text, (line) => index.idsWithin(line).includes(flagId)) : [];
    const referenced = references.filter(({ id }) => id === flagId).map(({ line }) => line);
    return [...new Set([...named, ...referenced])].map((line) => ({ file, line }));
  });
  const inConfig = configs.flatMap(({ file, text }) =>
    linesContaining(text, flagId).map((line) => ({ file, line })),
  );
  return [...inCode, ...inConfig].sort(byLocation);
}

/**
 * Builds the Flag Manifest for a repository. Deterministic: no model is involved, and the same
 * files always give the same manifest.
 */
export function buildManifest({ repoPath, git, accessors }) {
  const flags = loadFlags(repoPath);
  const scan = scanRepository({ repoPath, git, accessors, ids: flags.map(({ id }) => id) });
  return flags.map((definition) => describeFlag(definition, scan)).sort((left, right) => byText(left.id, right.id));
}
