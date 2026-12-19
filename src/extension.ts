import * as path from 'node:path';
import * as vscode from 'vscode';
import { GherkinStep, parseFeature } from './gherkin';
import { IndexedDefinition, matchStep, StepMatch, StepProblem, SuiteScope } from './matcher';
import { StepIndex } from './stepIndex';
import { SuiteConfiguration } from './suiteConfig';
import { expandContextClasses, Suite, suiteContainsFile, suiteRunsScenario } from './suites';

const FEATURE_SELECTOR: vscode.DocumentSelector = { language: 'gherkin' };
const SEMANTIC_LEGEND = new vscode.SemanticTokensLegend(['parameter']);

interface AnalyzedStep {
  step: GherkinStep;
  match: StepMatch;
}

/** Parses feature documents and matches their steps, cached per document version and index state. */
class FeatureAnalyzer {
  private cache = new Map<string, { version: number; generation: number; steps: AnalyzedStep[] }>();
  private suiteDefinitions = new Map<Suite, IndexedDefinition[]>();
  private generation = 0;

  constructor(
    private readonly index: StepIndex,
    private readonly suiteConfig: SuiteConfiguration,
  ) {}

  invalidate(): void {
    this.generation++;
    this.suiteDefinitions.clear();
  }

  /** The definitions of the suite's contexts, including those of their parent classes and traits. */
  private definitionsOf(suite: Suite): IndexedDefinition[] {
    let definitions = this.suiteDefinitions.get(suite);
    if (!definitions) {
      const classes = expandContextClasses(suite.contexts, this.index.classes);
      definitions = this.index.definitions.filter(
        (definition) => definition.className !== undefined && classes.has(definition.className.toLowerCase()),
      );
      this.suiteDefinitions.set(suite, definitions);
    }
    return definitions;
  }

  /** Suites that include this feature file; undefined when no suite configuration is available. */
  private scopesFor(document: vscode.TextDocument, featureTitle: string): SuiteScope[] | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    const suites = folder ? this.suiteConfig.suitesFor(folder) : undefined;
    if (!folder || !suites) return undefined;
    const relativeFile = path.relative(folder.uri.fsPath, document.uri.fsPath).split(path.sep).join('/');
    return suites
      .filter((suite) => suiteContainsFile(suite, relativeFile))
      .map((suite) => ({
        name: suite.name,
        definitions: this.definitionsOf(suite),
        runs: (tags, scenarioTitle) => suiteRunsScenario(suite, tags, featureTitle, scenarioTitle),
      }));
  }

  forget(document: vscode.TextDocument): void {
    this.cache.delete(document.uri.toString());
  }

  analyze(document: vscode.TextDocument): AnalyzedStep[] {
    const key = document.uri.toString();
    const cached = this.cache.get(key);
    if (cached && cached.version === document.version && cached.generation === this.generation) {
      return cached.steps;
    }
    const definitions = this.index.definitions;
    const feature = parseFeature(document.getText());
    const scopes = this.scopesFor(document, feature.title);
    const steps = feature.steps.map((step) => ({ step, match: matchStep(step, definitions, scopes) }));
    this.cache.set(key, { version: document.version, generation: this.generation, steps });
    return steps;
  }

  stepAt(document: vscode.TextDocument, position: vscode.Position): AnalyzedStep | undefined {
    return this.analyze(document).find(({ step }) => step.line === position.line);
  }
}

function textRange(step: GherkinStep): vscode.Range {
  return new vscode.Range(step.line, step.textStart, step.line, step.textStart + step.text.length);
}

function methodLabel(definition: IndexedDefinition): string {
  const className = definition.className?.split('\\').pop();
  return className ? `${className}::${definition.methodName}()` : `${definition.methodName}()`;
}

function methodRange(definition: IndexedDefinition): vscode.Range {
  const { line, character } = definition.methodPosition;
  return new vscode.Range(line, character, line, character + definition.methodName.length);
}

class StepDefinitionProvider implements vscode.DefinitionProvider {
  constructor(private readonly analyzer: FeatureAnalyzer) {}

  provideDefinition(document: vscode.TextDocument, position: vscode.Position): vscode.LocationLink[] | undefined {
    const analyzed = this.analyzer.stepAt(document, position);
    if (!analyzed || position.character < analyzed.step.keywordStart) return undefined;
    return analyzed.match.definitions.map((definition) => ({
      originSelectionRange: textRange(analyzed.step),
      targetUri: vscode.Uri.parse(definition.file),
      targetRange: methodRange(definition),
      targetSelectionRange: methodRange(definition),
    }));
  }
}

class StepHoverProvider implements vscode.HoverProvider {
  constructor(private readonly analyzer: FeatureAnalyzer) {}

  provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    const analyzed = this.analyzer.stepAt(document, position);
    if (!analyzed) return undefined;
    const range = textRange(analyzed.step);
    if (!range.contains(position) || analyzed.match.definitions.length === 0) return undefined;

    const markdown = new vscode.MarkdownString();
    for (const definition of analyzed.match.definitions) {
      const target = vscode.Uri.parse(definition.file).with({ fragment: `L${definition.methodPosition.line + 1}` });
      const suites = analyzed.match.suites.get(definition) ?? [];
      const suffix = suites.length > 0 ? ` — suite ${suites.map((suite) => `\`${suite}\``).join(', ')}` : '';
      markdown.appendMarkdown(`**${definition.keyword}** [${methodLabel(definition)}](${target.toString()})${suffix}\n\n`);
      markdown.appendCodeblock(definition.pattern, definition.kind === 'regex' ? 'regex' : 'plaintext');
    }
    return new vscode.Hover(markdown, range);
  }
}

class StepParameterTokensProvider implements vscode.DocumentSemanticTokensProvider {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeSemanticTokens = this.changeEmitter.event;

  constructor(private readonly analyzer: FeatureAnalyzer) {}

  refresh(): void {
    this.changeEmitter.fire();
  }

  provideDocumentSemanticTokens(document: vscode.TextDocument): vscode.SemanticTokens {
    const builder = new vscode.SemanticTokensBuilder(SEMANTIC_LEGEND);
    for (const { step, match } of this.analyzer.analyze(document)) {
      for (const parameter of match.parameters) {
        builder.push(step.line, step.textStart + parameter.start, parameter.end - parameter.start, 0);
      }
    }
    return builder.build();
  }
}

class Diagnostics implements vscode.Disposable {
  private readonly features = vscode.languages.createDiagnosticCollection('behat');
  private readonly patterns = vscode.languages.createDiagnosticCollection('behat-patterns');

  constructor(
    private readonly analyzer: FeatureAnalyzer,
    private readonly index: StepIndex,
    private readonly suiteConfig: SuiteConfiguration,
  ) {}

  updateFeature(document: vscode.TextDocument): void {
    if (document.languageId !== 'gherkin' || !this.index.isReady || !this.suiteConfig.isLoaded) return;
    const config = vscode.workspace.getConfiguration('behat.diagnostics', document);
    const reportUndefined = config.get<boolean>('undefinedSteps', true);
    const reportAmbiguous = config.get<boolean>('ambiguousSteps', true);
    const diagnostics: vscode.Diagnostic[] = [];

    for (const { step, match } of this.analyzer.analyze(document)) {
      const range = textRange(step);
      if (reportUndefined && match.undefinedSteps.length > 0) {
        const diagnostic = new vscode.Diagnostic(range, undefinedMessage(step, match.undefinedSteps), vscode.DiagnosticSeverity.Warning);
        diagnostic.source = 'behat';
        diagnostic.code = 'undefined-step';
        diagnostics.push(diagnostic);
      }
      if (reportAmbiguous && match.ambiguousSteps.length > 0) {
        const problems = match.ambiguousSteps;
        const involved = [...new Set(problems.flatMap((problem) => problem.definitions))];
        const diagnostic = new vscode.Diagnostic(range, ambiguousMessage(problems), vscode.DiagnosticSeverity.Error);
        diagnostic.source = 'behat';
        diagnostic.code = 'ambiguous-step';
        diagnostic.relatedInformation = involved.map(
          (definition) =>
            new vscode.DiagnosticRelatedInformation(
              new vscode.Location(vscode.Uri.parse(definition.file), methodRange(definition)),
              definition.pattern,
            ),
        );
        diagnostics.push(diagnostic);
      }
    }
    this.features.set(document.uri, diagnostics);
  }

  clearFeature(document: vscode.TextDocument): void {
    this.features.delete(document.uri);
  }

  /** Warns in the PHP file when a step pattern cannot be converted, so its steps show as undefined for a reason. */
  updatePatterns(): void {
    this.patterns.clear();
    for (const [file, definitions] of this.index.files) {
      const diagnostics = definitions
        .filter((definition) => definition.error)
        .map((definition) => {
          const { line, character } = definition.patternPosition;
          const diagnostic = new vscode.Diagnostic(
            new vscode.Range(line, character, line, character + definition.pattern.length + 2),
            `Behat Support cannot use this step pattern: ${definition.error}`,
            vscode.DiagnosticSeverity.Warning,
          );
          diagnostic.source = 'behat';
          return diagnostic;
        });
      if (diagnostics.length > 0) this.patterns.set(vscode.Uri.parse(file), diagnostics);
    }
  }

  dispose(): void {
    this.features.dispose();
    this.patterns.dispose();
  }
}

const inSuite = (problem: StepProblem) => (problem.suite ? ` in suite "${problem.suite}"` : '');

function undefinedMessage(step: GherkinStep, problems: StepProblem[]): string {
  if (problems.length === 1 && problems[0].text === step.text) {
    return `Undefined step${inSuite(problems[0])}: ${step.text}`;
  }
  return `Undefined step:\n${problems.map((problem) => `• ${problem.text}${inSuite(problem)}`).join('\n')}`;
}

function ambiguousMessage(problems: StepProblem[]): string {
  return problems
    .map(
      (problem) =>
        `Ambiguous step${inSuite(problem)}, it matches ${problem.definitions.length} definitions: ` +
        problem.definitions.map(methodLabel).join(', '),
    )
    .join('\n');
}

export interface BehatExtensionApi {
  ready: Promise<void>;
  index: StepIndex;
  suites: SuiteConfiguration;
}

export function activate(context: vscode.ExtensionContext): BehatExtensionApi {
  const output = vscode.window.createOutputChannel('Behat');
  const index = new StepIndex(output);
  const suiteConfig = new SuiteConfiguration(output);
  const analyzer = new FeatureAnalyzer(index, suiteConfig);
  const diagnostics = new Diagnostics(analyzer, index, suiteConfig);
  const tokens = new StepParameterTokensProvider(analyzer);

  const featureTimers = new Map<string, NodeJS.Timeout>();
  const scheduleFeature = (document: vscode.TextDocument) => {
    if (document.languageId !== 'gherkin') return;
    const key = document.uri.toString();
    clearTimeout(featureTimers.get(key));
    featureTimers.set(
      key,
      setTimeout(() => {
        featureTimers.delete(key);
        diagnostics.updateFeature(document);
      }, 200),
    );
  };
  const refreshAll = () => {
    analyzer.invalidate();
    vscode.workspace.textDocuments.forEach((document) => diagnostics.updateFeature(document));
    diagnostics.updatePatterns();
    tokens.refresh();
  };

  context.subscriptions.push(
    output,
    index,
    suiteConfig,
    diagnostics,
    vscode.languages.registerDefinitionProvider(FEATURE_SELECTOR, new StepDefinitionProvider(analyzer)),
    vscode.languages.registerHoverProvider(FEATURE_SELECTOR, new StepHoverProvider(analyzer)),
    vscode.languages.registerDocumentSemanticTokensProvider(FEATURE_SELECTOR, tokens, SEMANTIC_LEGEND),
    index.onDidChange(refreshAll),
    suiteConfig.onDidChange(refreshAll),
    vscode.workspace.onDidOpenTextDocument((document) => diagnostics.updateFeature(document)),
    vscode.workspace.onDidChangeTextDocument((event) => scheduleFeature(event.document)),
    vscode.workspace.onDidCloseTextDocument((document) => {
      analyzer.forget(document);
      diagnostics.clearFeature(document);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('behat.diagnostics')) refreshAll();
    }),
    vscode.commands.registerCommand('behat.reindex', async () => {
      await Promise.all([index.rebuild(), suiteConfig.load()]);
      vscode.window.setStatusBarMessage(`Behat: ${index.definitions.length} step definitions indexed`, 3000);
    }),
    { dispose: () => featureTimers.forEach((timer) => clearTimeout(timer)) },
  );

  const ready = Promise.all([index.rebuild(), suiteConfig.load()]).then(() => undefined);
  return { ready, index, suites: suiteConfig };
}

export function deactivate(): void {}
