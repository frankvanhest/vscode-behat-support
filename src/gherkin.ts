/**
 * Line based Gherkin reader that finds the steps in a .feature file, including the
 * Examples rows of Scenario Outlines.
 */

interface Dialect {
  feature: string[];
  background: string[];
  rule: string[];
  scenario: string[];
  scenarioOutline: string[];
  examples: string[];
  steps: string[];
}

// Keywords taken from the official Gherkin i18n definitions (gherkin-languages.json).
export const DIALECTS: Record<string, Dialect> = {
  en: {
    feature: ['Feature', 'Business Need', 'Ability'],
    background: ['Background'],
    rule: ['Rule'],
    scenario: ['Example', 'Scenario'],
    scenarioOutline: ['Scenario Outline', 'Scenario Template'],
    examples: ['Examples', 'Scenarios'],
    steps: ['Given ', 'When ', 'Then ', 'And ', 'But ', '* '],
  },
  nl: {
    feature: ['Functionaliteit'],
    background: ['Achtergrond'],
    rule: ['Regel'],
    scenario: ['Voorbeeld', 'Scenario'],
    scenarioOutline: ['Abstract Scenario'],
    examples: ['Voorbeelden'],
    steps: ['Gegeven ', 'Stel ', 'Als ', 'Wanneer ', 'Dan ', 'En ', 'Maar ', '* '],
  },
};

export interface ExampleRow {
  /** Placeholder name to value. */
  values: Record<string, string>;
  line: number;
  /** Tags of the Examples table the row belongs to. */
  tags: string[];
}

export interface Scenario {
  kind: 'scenario' | 'background';
  line: number;
  title: string;
  /** Feature, rule and scenario tags together. */
  tags: string[];
  examples: ExampleRow[];
  /** For a Background: the scenarios it runs before. */
  scenarios: Scenario[];
}

export interface GherkinStep {
  /** 0-based line number. */
  line: number;
  keyword: string;
  keywordStart: number;
  text: string;
  textStart: number;
  scenario: Scenario | undefined;
}

export interface FeatureDocument {
  language: string;
  title: string;
  steps: GherkinStep[];
}

export function parseFeature(source: string): FeatureDocument {
  const lines = source.split(/\r?\n/);
  const language = detectLanguage(lines);
  const dialect = DIALECTS[language] ?? DIALECTS.en;
  const stepKeywords = [...dialect.steps].sort((a, b) => b.length - a.length);
  const sections = sectionMatchers(dialect);

  const steps: GherkinStep[] = [];
  let title = '';
  let scenario: Scenario | undefined;
  let featureTags: string[] = [];
  let ruleTags: string[] = [];
  let pendingTags: string[] = [];
  let featureBackground: Scenario | undefined;
  let ruleBackground: Scenario | undefined;
  let insideRule = false;
  let inExamples = false;
  let examplesTags: string[] = [];
  let exampleHeader: string[] | undefined;
  let docStringFence: string | undefined;

  lines.forEach((raw, line) => {
    const trimmed = raw.trim();
    const indent = raw.length - raw.trimStart().length;

    if (docStringFence) {
      if (trimmed.startsWith(docStringFence)) docStringFence = undefined;
      return;
    }
    if (trimmed.startsWith('"""') || trimmed.startsWith('```')) {
      docStringFence = trimmed.slice(0, 3);
      return;
    }
    if (trimmed.startsWith('@')) {
      pendingTags.push(...parseTags(trimmed));
      return;
    }
    if (trimmed === '' || trimmed.startsWith('#')) {
      return;
    }

    if (trimmed.startsWith('|')) {
      if (inExamples && scenario) {
        const cells = splitTableRow(trimmed);
        if (!exampleHeader) {
          exampleHeader = cells;
        } else {
          const values: Record<string, string> = {};
          exampleHeader.forEach((name, index) => (values[name] = cells[index] ?? ''));
          scenario.examples.push({ values, line, tags: examplesTags });
        }
      }
      return;
    }

    const section = sections.find((matcher) => matcher.test(trimmed));
    if (section) {
      const kind = section.kind;
      const sectionTitle = trimmed.slice(trimmed.indexOf(':') + 1).trim();
      const tags = pendingTags;
      pendingTags = [];

      if (kind === 'examples') {
        inExamples = true;
        examplesTags = tags;
        exampleHeader = undefined;
        return;
      }
      inExamples = false;

      if (kind === 'feature') {
        title = sectionTitle;
        featureTags = tags;
        insideRule = false;
        scenario = undefined;
      } else if (kind === 'rule') {
        ruleTags = tags;
        insideRule = true;
        ruleBackground = undefined;
        scenario = undefined;
      } else {
        scenario = {
          kind: kind === 'background' ? 'background' : 'scenario',
          line,
          title: sectionTitle,
          tags: [...featureTags, ...ruleTags, ...tags],
          examples: [],
          scenarios: [],
        };
        if (kind === 'background') {
          if (insideRule) ruleBackground = scenario;
          else featureBackground = scenario;
        } else {
          featureBackground?.scenarios.push(scenario);
          ruleBackground?.scenarios.push(scenario);
        }
      }
      return;
    }

    const keyword = stepKeywords.find((candidate) => trimmed.startsWith(candidate));
    if (keyword) {
      const afterKeyword = raw.slice(indent + keyword.length);
      const leading = afterKeyword.length - afterKeyword.trimStart().length;
      steps.push({
        line,
        keyword: keyword.trim(),
        keywordStart: indent,
        text: afterKeyword.trim(),
        textStart: indent + keyword.length + leading,
        scenario,
      });
    }
  });

  return { language, title, steps };
}

function parseTags(line: string): string[] {
  const tags: string[] = [];
  for (const part of line.split(/\s+/)) {
    if (part.startsWith('#')) break;
    if (part.startsWith('@') && part.length > 1) tags.push(part);
  }
  return tags;
}

function detectLanguage(lines: string[]): string {
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const match = /^#\s*language\s*:\s*([\w-]+)/.exec(trimmed);
    if (match) return match[1];
    if (!trimmed.startsWith('#')) break;
  }
  return 'en';
}

function sectionMatchers(dialect: Dialect) {
  const build = (kind: string, keywords: string[]) =>
    keywords.map((keyword) => ({ kind, test: (text: string) => text.startsWith(keyword + ':') }));
  return [
    ...build('scenario', dialect.scenarioOutline),
    ...build('examples', dialect.examples),
    ...build('scenario', dialect.scenario),
    ...build('background', dialect.background),
    ...build('feature', dialect.feature),
    ...build('rule', dialect.rule),
  ];
}

function splitTableRow(row: string): string[] {
  const cells: string[] = [];
  let current = '';
  for (let i = 1; i < row.length; i++) {
    const char = row[i];
    if (char === '\\' && i + 1 < row.length) {
      const next = row[i + 1];
      current += next === 'n' ? '\n' : next;
      i++;
      continue;
    }
    if (char === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  return cells;
}
