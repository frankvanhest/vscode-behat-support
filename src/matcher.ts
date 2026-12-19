import { GherkinStep, Scenario } from './gherkin';
import { compilePattern, PatternKind } from './pattern';
import { StepDefinition } from './php';

export interface IndexedDefinition extends StepDefinition {
  /** Identifies the file the definition comes from (a URI string in the extension). */
  file: string;
  kind: PatternKind | undefined;
  regex: RegExp | undefined;
  error: string | undefined;
}

export function indexDefinition(definition: StepDefinition, file: string): IndexedDefinition {
  try {
    const compiled = compilePattern(definition.pattern);
    return { ...definition, file, kind: compiled.kind, regex: compiled.regex, error: undefined };
  } catch (error) {
    return { ...definition, file, kind: undefined, regex: undefined, error: (error as Error).message };
  }
}

/** A Behat suite as seen by the matcher: its definitions and whether it runs a given scenario. */
export interface SuiteScope {
  name: string;
  definitions: readonly IndexedDefinition[];
  runs(tags: readonly string[], scenarioTitle: string): boolean;
}

export interface ParameterRange {
  start: number;
  end: number;
}

export interface StepProblem {
  /** The step text as Behat runs it (after Examples substitution). */
  text: string;
  /** Suite the problem occurs in; undefined when no suite configuration is used. */
  suite: string | undefined;
  definitions: IndexedDefinition[];
}

export interface StepMatch {
  /** All definitions the step resolves to, over all suites that run it. */
  definitions: IndexedDefinition[];
  /** Suites per matched definition (empty when no suite configuration is used). */
  suites: Map<IndexedDefinition, string[]>;
  undefinedSteps: StepProblem[];
  ambiguousSteps: StepProblem[];
  /** Ranges of the step arguments, relative to the step text. Empty for outline steps. */
  parameters: ParameterRange[];
}

export function matchText(text: string, definitions: readonly IndexedDefinition[]): IndexedDefinition[] {
  return uniqueDefinitions(
    definitions.filter((definition) => {
      if (!definition.regex) return false;
      definition.regex.lastIndex = 0;
      return definition.regex.test(text);
    }),
  );
}

interface Execution {
  text: string;
  tags: readonly string[];
  scenarioTitle: string;
}

/** Every way Behat executes this step: per Examples row, and for Background steps per scenario. */
export function executionsOf(step: GherkinStep): Execution[] {
  const scenario = step.scenario;
  if (!scenario) return [{ text: step.text, tags: [], scenarioTitle: '' }];

  const substitute = (values: Record<string, string>) =>
    step.text.replace(/<([^>]+)>/g, (match, name: string) => (name in values ? values[name] : match));
  const ofScenario = (target: Scenario, text: (values: Record<string, string>) => string): Execution[] =>
    target.examples.length === 0
      ? [{ text: step.text, tags: target.tags, scenarioTitle: target.title }]
      : target.examples.map((row) => ({ text: text(row.values), tags: [...target.tags, ...row.tags], scenarioTitle: target.title }));

  if (scenario.kind === 'background') {
    const executions = scenario.scenarios.flatMap((target) => ofScenario(target, () => step.text));
    return executions.length > 0 ? executions : [{ text: step.text, tags: scenario.tags, scenarioTitle: '' }];
  }
  return ofScenario(scenario, substitute);
}

/**
 * Matches a step. With `suites` (the suites that include this feature file) undefined and ambiguous
 * steps are judged per suite, like Behat does. Without suite information all definitions are used.
 */
export function matchStep(
  step: GherkinStep,
  allDefinitions: readonly IndexedDefinition[],
  suites?: readonly SuiteScope[],
): StepMatch {
  const matched = new Map<IndexedDefinition, Set<string>>();
  const undefinedSteps = new Map<string, StepProblem>();
  const ambiguousSteps = new Map<string, StepProblem>();
  const cache = new Map<string, IndexedDefinition[]>();

  const find = (text: string, scopeName: string, definitions: readonly IndexedDefinition[]) => {
    const key = `${scopeName}\u0000${text}`;
    let found = cache.get(key);
    if (!found) {
      found = matchText(text, definitions);
      cache.set(key, found);
    }
    return found;
  };

  for (const execution of executionsOf(step)) {
    const running = suites?.filter((suite) => suite.runs(execution.tags, execution.scenarioTitle)) ?? [];

    if (running.length === 0) {
      // no suite information, or no suite runs this scenario: fall back to all definitions
      const found = find(execution.text, '', allDefinitions);
      found.forEach((definition) => matched.set(definition, matched.get(definition) ?? new Set()));
      if (found.length === 0) addProblem(undefinedSteps, { text: execution.text, suite: undefined, definitions: [] });
      // ambiguity only counts within a suite; without suite information behave like a single suite
      if (found.length > 1 && suites === undefined) {
        addProblem(ambiguousSteps, { text: execution.text, suite: undefined, definitions: found });
      }
      continue;
    }

    for (const suite of running) {
      const found = find(execution.text, suite.name, suite.definitions);
      for (const definition of found) {
        const names = matched.get(definition) ?? new Set<string>();
        names.add(suite.name);
        matched.set(definition, names);
      }
      if (found.length === 0) addProblem(undefinedSteps, { text: execution.text, suite: suite.name, definitions: [] });
      if (found.length > 1) addProblem(ambiguousSteps, { text: execution.text, suite: suite.name, definitions: found });
    }
  }

  const definitions = [...matched.keys()];
  const isPlainStep = !/<[^>]+>/.test(step.text);
  const parameters = isPlainStep && definitions.length > 0 ? parameterRanges(step.text, definitions[0]) : [];

  return {
    definitions,
    suites: new Map([...matched].map(([definition, names]) => [definition, [...names].sort()])),
    undefinedSteps: [...undefinedSteps.values()],
    ambiguousSteps: [...ambiguousSteps.values()],
    parameters,
  };
}

function addProblem(problems: Map<string, StepProblem>, problem: StepProblem): void {
  const key = `${problem.suite ?? ''}\u0000${problem.text}`;
  if (!problems.has(key)) problems.set(key, problem);
}

/** The same method can be indexed twice (e.g. a file open in two places); count it once. */
function uniqueDefinitions(definitions: IndexedDefinition[]): IndexedDefinition[] {
  const seen = new Map<string, IndexedDefinition>();
  for (const definition of definitions) {
    const key = `${definition.className}::${definition.methodName}::${definition.pattern}`;
    if (!seen.has(key)) seen.set(key, definition);
  }
  return [...seen.values()];
}

export function parameterRanges(text: string, definition: IndexedDefinition): ParameterRange[] {
  if (!definition.regex) return [];
  definition.regex.lastIndex = 0;
  const match = definition.regex.exec(text);
  const indices = match?.indices;
  if (!indices) return [];

  const ranges: ParameterRange[] = [];
  for (let group = 1; group < indices.length; group++) {
    const range = indices[group];
    if (!range || range[1] <= range[0]) continue;
    // skip groups nested inside a group we already highlight
    if (ranges.some((existing) => range[0] >= existing.start && range[1] <= existing.end)) continue;
    ranges.push({ start: range[0], end: range[1] });
  }
  return ranges.sort((a, b) => a.start - b.start);
}
