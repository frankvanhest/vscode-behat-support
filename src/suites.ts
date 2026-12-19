/**
 * Behat suite configuration: which feature paths, filters and context classes each suite uses.
 * The configuration itself comes from running behat.php through PHP (see suiteConfig.ts),
 * because contexts are often computed at runtime.
 */
import type { ClassInfo } from './php';

export interface SuiteFilters {
  tags?: string;
  name?: string;
}

export interface Suite {
  name: string;
  /** Paths relative to the project root, using forward slashes, without trailing slash. */
  paths: string[];
  filters: SuiteFilters;
  /** Fully qualified context class names. */
  contexts: string[];
}

/** Output of the PHP dump script. */
export interface ConfigDump {
  /** Working directory of the PHP process (the project root, possibly inside a container). */
  root: string;
  /** Directory of the configuration file, the value of %paths.base%. */
  base: string;
  config: unknown;
}

export const DUMP_MARKER = '<<<BEHAT-SUITES>>>';

/** PHP script that prints the configuration as JSON. Runs with the project root as working directory. */
export function dumpScript(configFile: string): string {
  return `<?php
error_reporting(E_ALL & ~E_DEPRECATED & ~E_USER_DEPRECATED);
$root = getcwd();
$configFile = $root . '/' . ${JSON.stringify(configFile).replace(/\$/g, '\\$')};
if (is_file($root . '/vendor/autoload.php')) {
    require $root . '/vendor/autoload.php';
}
ob_start();
$config = require $configFile;
ob_end_clean();
if (is_object($config) && method_exists($config, 'toArray')) {
    $config = $config->toArray();
}
echo "\\n${DUMP_MARKER}" . json_encode(
    ['root' => $root, 'base' => dirname(realpath($configFile)), 'config' => $config],
    JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR
);
`;
}

export function parseDumpOutput(stdout: string): ConfigDump {
  const index = stdout.lastIndexOf(DUMP_MARKER);
  if (index === -1) throw new Error('No configuration found in the PHP output');
  return JSON.parse(stdout.slice(index + DUMP_MARKER.length)) as ConfigDump;
}

type SuiteSettings = { paths?: unknown; filters?: unknown; contexts?: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Returns the suites of a profile. Like Behat, a named profile inherits the suites of the
 * default profile; a suite set to false is disabled.
 */
export function resolveSuites(dump: ConfigDump, profile = 'default'): Suite[] {
  const config = isRecord(dump.config) ? dump.config : {};
  const suites = new Map<string, SuiteSettings>();

  const apply = (profileName: string) => {
    const settings = config[profileName];
    if (!isRecord(settings) || !isRecord(settings.suites)) return;
    for (const [name, suite] of Object.entries(settings.suites)) {
      if (suite === false || suite === null) suites.delete(name);
      else if (isRecord(suite)) suites.set(name, { ...(suites.get(name) ?? {}), ...suite });
    }
  };
  apply('default');
  if (profile !== 'default') apply(profile);

  return [...suites.entries()].map(([name, settings]) => ({
    name,
    paths: toPaths(settings.paths, dump),
    filters: toFilters(settings.filters),
    contexts: toContexts(settings.contexts),
  }));
}

function toPaths(value: unknown, dump: ConfigDump): string[] {
  const raw = Array.isArray(value) && value.length > 0 ? value : ['%paths.base%/features'];
  const root = trimSlash(dump.root.replace(/\\/g, '/'));
  return raw
    .filter((path): path is string => typeof path === 'string')
    .map((path) => {
      let resolved = path.replace(/%paths\.base%/g, dump.base).replace(/\\/g, '/');
      resolved = resolved.replace(/:\d+$/, ''); // feature.feature:12
      if (!resolved.startsWith('/') && !/^[A-Za-z]:\//.test(resolved)) return trimSlash(normalize(resolved));
      resolved = normalize(resolved);
      if (resolved === root) return '';
      return resolved.startsWith(root + '/') ? trimSlash(resolved.slice(root.length + 1)) : undefined;
    })
    .filter((path): path is string => path !== undefined);
}

function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '.' || (part === '' && parts.length > 0)) continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

const trimSlash = (path: string) => path.replace(/\/+$/, '');

function toFilters(value: unknown): SuiteFilters {
  if (!isRecord(value)) return {};
  return {
    tags: typeof value.tags === 'string' ? value.tags : undefined,
    name: typeof value.name === 'string' ? value.name : undefined,
  };
}

function toContexts(value: unknown): string[] {
  const contexts: string[] = [];
  const add = (name: unknown) => {
    if (typeof name === 'string') contexts.push(name.replace(/^\\/, ''));
  };
  const entries = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
  for (const entry of entries) {
    if (typeof entry === 'string') add(entry);
    else if (isRecord(entry)) Object.keys(entry).forEach(add); // context with constructor arguments
  }
  return contexts;
}

/** Whether a feature file (relative to the project root, forward slashes) is in one of the suite paths. */
export function suiteContainsFile(suite: Suite, relativeFile: string): boolean {
  return suite.paths.some((path) => path === '' || relativeFile === path || relativeFile.startsWith(path + '/'));
}

/** Behat's TagFilterMatcher: `,` is OR, `&&` is AND, `~` negates. */
export function matchesTagFilter(filter: string, tags: readonly string[]): boolean {
  const trimmed = filter.trim();
  if (trimmed === '') return true;
  const normalizedTags = tags.map((tag) => (tag.startsWith('@') ? tag : '@' + tag));

  return trimmed.split('&&').every((andPart) =>
    andPart.split(',').some((raw) => {
      const tag = raw.trim();
      const negated = tag.startsWith('~');
      let name = negated ? tag.slice(1).trim() : tag;
      if (!name.startsWith('@')) name = '@' + name;
      return normalizedTags.includes(name) !== negated;
    }),
  );
}

/** Behat's NameFilter: a /regex/ or a substring of the feature or scenario title. */
export function matchesNameFilter(filter: string, featureTitle: string, scenarioTitle: string): boolean {
  const test = (text: string) => {
    if (!text) return false;
    if (filter.startsWith('/')) {
      const end = filter.lastIndexOf('/');
      try {
        return new RegExp(filter.slice(1, end), filter.slice(end + 1).replace(/[^imsu]/g, '')).test(text);
      } catch {
        return false;
      }
    }
    return text.includes(filter);
  };
  return test(featureTitle) || test(scenarioTitle);
}

export function suiteRunsScenario(suite: Suite, tags: readonly string[], featureTitle: string, scenarioTitle: string): boolean {
  if (suite.filters.tags !== undefined && !matchesTagFilter(suite.filters.tags, tags)) return false;
  if (suite.filters.name !== undefined && !matchesNameFilter(suite.filters.name, featureTitle, scenarioTitle)) return false;
  return true;
}

/** The context classes plus all their parent classes and traits (recursively). */
export function expandContextClasses(contexts: readonly string[], classes: ReadonlyMap<string, ClassInfo>): Set<string> {
  const result = new Set<string>();
  const queue = [...contexts];
  while (queue.length > 0) {
    const name = queue.pop()!;
    const key = name.toLowerCase();
    if (result.has(key)) continue;
    result.add(key);
    const info = classes.get(key);
    if (info?.parent) queue.push(info.parent);
    if (info) queue.push(...info.traits);
  }
  return result;
}
