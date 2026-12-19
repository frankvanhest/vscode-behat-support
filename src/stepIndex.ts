import * as vscode from 'vscode';
import { IndexedDefinition, indexDefinition } from './matcher';
import { ClassInfo, mayContainStepDefinitions, mayDeclareInheritance, parsePhpFile } from './php';

/** Keeps the step definitions of all configured PHP files up to date. */
export class StepIndex implements vscode.Disposable {
  private readonly byFile = new Map<string, IndexedDefinition[]>();
  private readonly classesByFile = new Map<string, ClassInfo[]>();
  private classMap = new Map<string, ClassInfo>();
  private trackedFiles = new Set<string>();
  private all: IndexedDefinition[] = [];
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [];
  private rebuildTimer: NodeJS.Timeout | undefined;
  private readonly documentTimers = new Map<string, NodeJS.Timeout>();
  private building: Promise<void> | undefined;
  private queued: Promise<void> | undefined;
  /** False until the first full index is available, so features do not flash as all-undefined. */
  isReady = false;

  readonly onDidChange = this.changeEmitter.event;

  constructor(private readonly output: vscode.OutputChannel) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.php');
    this.disposables.push(
      watcher,
      this.changeEmitter,
      watcher.onDidCreate(() => this.scheduleRebuild()),
      watcher.onDidDelete((uri) => this.removeFile(uri)),
      watcher.onDidChange((uri) => {
        if (this.trackedFiles.has(uri.toString())) void this.updateFromDisk(uri);
      }),
      vscode.workspace.onDidChangeTextDocument((event) => this.onDocumentChanged(event.document)),
      vscode.workspace.onDidCloseTextDocument((document) => {
        if (document.languageId === 'php' && this.trackedFiles.has(document.uri.toString())) {
          void this.updateFromDisk(document.uri);
        }
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('behat.stepDefinitions')) this.scheduleRebuild();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.scheduleRebuild()),
    );
  }

  get definitions(): readonly IndexedDefinition[] {
    return this.all;
  }

  /** Classes, traits and enums by lower-cased fully qualified name, for parent and trait lookups. */
  get classes(): ReadonlyMap<string, ClassInfo> {
    return this.classMap;
  }

  /** Definitions per file URI, used to report patterns that cannot be converted. */
  get files(): ReadonlyMap<string, IndexedDefinition[]> {
    return this.byFile;
  }

  /** Rebuilds the index; when a rebuild is already running, resolves after a fresh one that starts once it is done. */
  rebuild(): Promise<void> {
    if (this.building) {
      // settings or files changed during a rebuild: run once more afterwards
      this.queued ??= this.building.then(() => {
        this.queued = undefined;
        return this.rebuild();
      });
      return this.queued;
    }
    this.building = this.doRebuild().finally(() => (this.building = undefined));
    return this.building;
  }

  private async doRebuild(): Promise<void> {
    const started = Date.now();
    const uris = await this.findFiles();
    this.trackedFiles = new Set(uris.map((uri) => uri.toString()));
    this.byFile.clear();
    this.classesByFile.clear();

    const batchSize = 64;
    for (let i = 0; i < uris.length; i += batchSize) {
      await Promise.all(uris.slice(i, i + batchSize).map((uri) => this.readAndParse(uri)));
    }

    this.publish();
    this.output.appendLine(
      `Indexed ${this.all.length} step definitions from ${this.byFile.size} of ${uris.length} PHP files in ${Date.now() - started} ms`,
    );
  }

  private async findFiles(): Promise<vscode.Uri[]> {
    const config = vscode.workspace.getConfiguration('behat.stepDefinitions');
    const include = config.get<string[]>('include', ['**/*.php']);
    const exclude = config.get<string>('exclude', '**/{vendor,node_modules,var,.git}/**');

    const found = new Map<string, vscode.Uri>();
    for (const glob of include) {
      // an include that explicitly points into vendor/ should not be cancelled by the default exclude
      const uris = await vscode.workspace.findFiles(glob, glob.includes('vendor') ? undefined : exclude);
      uris.forEach((uri) => found.set(uri.toString(), uri));
    }
    return [...found.values()];
  }

  private async readAndParse(uri: vscode.Uri): Promise<void> {
    const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString());
    let source: string;
    try {
      source = open?.isDirty ? open.getText() : new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    } catch (error) {
      this.output.appendLine(`Cannot read ${uri.fsPath}: ${(error as Error).message}`);
      return;
    }
    this.parseInto(uri, source);
  }

  private parseInto(uri: vscode.Uri, source: string): void {
    const key = uri.toString();
    this.byFile.delete(key);
    this.classesByFile.delete(key);
    const hasSteps = mayContainStepDefinitions(source);
    if (!hasSteps && !mayDeclareInheritance(source)) return;
    try {
      const file = parsePhpFile(source);
      const definitions = file.definitions.map((definition) => indexDefinition(definition, key));
      if (definitions.length > 0) this.byFile.set(key, definitions);
      if (file.classes.length > 0) this.classesByFile.set(key, file.classes);
    } catch (error) {
      this.output.appendLine(`Cannot parse ${uri.fsPath}: ${(error as Error).message}`);
    }
  }

  private async updateFromDisk(uri: vscode.Uri): Promise<void> {
    await this.readAndParse(uri);
    this.publish();
  }

  private onDocumentChanged(document: vscode.TextDocument): void {
    const key = document.uri.toString();
    if (document.languageId !== 'php' || !this.trackedFiles.has(key)) return;
    clearTimeout(this.documentTimers.get(key));
    this.documentTimers.set(
      key,
      setTimeout(() => {
        this.documentTimers.delete(key);
        this.parseInto(document.uri, document.getText());
        this.publish();
      }, 300),
    );
  }

  private removeFile(uri: vscode.Uri): void {
    const key = uri.toString();
    this.trackedFiles.delete(key);
    const removedDefinitions = this.byFile.delete(key);
    if (this.classesByFile.delete(key) || removedDefinitions) this.publish();
  }

  private scheduleRebuild(): void {
    clearTimeout(this.rebuildTimer);
    this.rebuildTimer = setTimeout(() => void this.rebuild(), 500);
  }

  private publish(): void {
    this.isReady = true;
    this.all = [...this.byFile.values()].flat();
    this.classMap = new Map([...this.classesByFile.values()].flat().map((info) => [info.name.toLowerCase(), info]));
    this.changeEmitter.fire();
  }

  dispose(): void {
    clearTimeout(this.rebuildTimer);
    this.documentTimers.forEach((timer) => clearTimeout(timer));
    this.disposables.forEach((disposable) => disposable.dispose());
  }
}
