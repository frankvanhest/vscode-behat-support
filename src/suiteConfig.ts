import { spawn } from 'node:child_process';
import * as vscode from 'vscode';
import { DUMP_MARKER, dumpScript, parseDumpOutput, resolveSuites, Suite } from './suites';

const CONFIG_FILES = ['behat.php', 'behat.dist.php'];
const TIMEOUT_MS = 30000;

/**
 * Loads the suites of each workspace folder by running its Behat configuration through PHP.
 * When that is not possible the folder has no suites and steps are matched against all definitions.
 */
export class SuiteConfiguration implements vscode.Disposable {
  private readonly suites = new Map<string, Suite[]>();
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [];
  private reloadTimer: NodeJS.Timeout | undefined;
  private loading: Promise<void> | undefined;
  private queued: Promise<void> | undefined;
  private warned = false;
  /** False until the suites were loaded once, so features do not flash with cross-suite errors. */
  isLoaded = false;

  readonly onDidChange = this.changeEmitter.event;

  constructor(private readonly output: vscode.OutputChannel) {
    const configWatcher = vscode.workspace.createFileSystemWatcher(`**/{${CONFIG_FILES.join(',')}}`);
    // contexts are often discovered at runtime (e.g. by scanning a directory), so new or removed PHP files can change them
    const phpWatcher = vscode.workspace.createFileSystemWatcher('**/*.php', false, true, false);
    this.disposables.push(
      configWatcher,
      phpWatcher,
      this.changeEmitter,
      configWatcher.onDidChange(() => this.scheduleReload(500)),
      configWatcher.onDidCreate(() => this.scheduleReload(500)),
      configWatcher.onDidDelete(() => this.scheduleReload(500)),
      phpWatcher.onDidCreate((uri) => this.onPhpFileAddedOrRemoved(uri)),
      phpWatcher.onDidDelete((uri) => this.onPhpFileAddedOrRemoved(uri)),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (['behat.suites', 'behat.php', 'behat.configFile', 'behat.profile'].some((key) => event.affectsConfiguration(key))) {
          this.warned = false;
          this.scheduleReload(0);
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.scheduleReload(0)),
    );
  }

  /** The suites of the folder, or undefined when no suite configuration is available. */
  suitesFor(folder: vscode.WorkspaceFolder): Suite[] | undefined {
    return this.suites.get(folder.uri.toString());
  }

  /** Loads the suites; when a load is already running, resolves after a fresh load that starts once it is done. */
  load(): Promise<void> {
    if (this.loading) {
      this.queued ??= this.loading.then(() => {
        this.queued = undefined;
        return this.load();
      });
      return this.queued;
    }
    this.loading = this.loadAll().finally(() => (this.loading = undefined));
    return this.loading;
  }

  private async loadAll(): Promise<void> {
    const before = JSON.stringify([...this.suites]);
    const folders = vscode.workspace.workspaceFolders ?? [];
    const loaded = await Promise.all(folders.map(async (folder) => [folder, await this.loadFolder(folder)] as const));
    this.suites.clear();
    for (const [folder, suites] of loaded) {
      if (suites) this.suites.set(folder.uri.toString(), suites);
    }
    const firstLoad = !this.isLoaded;
    this.isLoaded = true;
    if (firstLoad || JSON.stringify([...this.suites]) !== before) this.changeEmitter.fire();
  }

  private async loadFolder(folder: vscode.WorkspaceFolder): Promise<Suite[] | undefined> {
    const config = vscode.workspace.getConfiguration('behat', folder);
    if (!config.get<boolean>('suites.enabled', true)) return undefined;

    const configFile = await this.findConfigFile(folder, config.get<string>('configFile', ''));
    if (!configFile) return undefined;

    const command = config
      .get<string[]>('php.command', ['php'])
      .filter((part) => part !== '')
      .map((part) => part.replace(/\$\{workspaceFolder\}/g, folder.uri.fsPath));
    const profile = config.get<string>('profile', 'default') || 'default';
    if (command.length === 0) return undefined;

    const started = Date.now();
    try {
      const stdout = await run(command, folder.uri.fsPath, dumpScript(configFile));
      const suites = resolveSuites(parseDumpOutput(stdout), profile);
      this.output.appendLine(
        `Loaded ${suites.length} suites from ${configFile} (profile "${profile}") in ${Date.now() - started} ms: ` +
          suites.map((suite) => `${suite.name} [${suite.paths.join(', ') || '.'}, ${suite.contexts.length} contexts]`).join('; '),
      );
      return suites.length > 0 ? suites : undefined;
    } catch (error) {
      const message = (error as Error).message;
      this.output.appendLine(`Cannot load the Behat suites of ${folder.name} with "${command.join(' ')}": ${message}`);
      this.output.appendLine('Steps are matched against all step definitions. Set "behat.php.command" to run PHP, e.g. inside Docker.');
      this.warn(folder, message);
      return undefined;
    }
  }

  private async findConfigFile(folder: vscode.WorkspaceFolder, configured: string): Promise<string | undefined> {
    const candidates = configured ? [configured] : CONFIG_FILES;
    for (const candidate of candidates) {
      try {
        await vscode.workspace.fs.stat(vscode.Uri.joinPath(folder.uri, candidate));
        return candidate;
      } catch {
        // try the next one
      }
    }
    if (configured) this.output.appendLine(`Behat configuration "${configured}" not found in ${folder.name}`);
    return undefined;
  }

  private warn(folder: vscode.WorkspaceFolder, message: string): void {
    if (this.warned) return;
    this.warned = true;
    const openSettings = 'Open settings';
    void vscode.window
      .showWarningMessage(
        `Behat: cannot read the suites of ${folder.name}, so duplicate steps are reported across suites. ${message}`,
        openSettings,
      )
      .then((choice) => {
        if (choice === openSettings) void vscode.commands.executeCommand('workbench.action.openSettings', 'behat.php.command');
      });
  }

  private onPhpFileAddedOrRemoved(uri: vscode.Uri): void {
    if (this.suites.size > 0 && !/[\\/](vendor|var|node_modules)[\\/]/.test(uri.fsPath)) this.scheduleReload(2000);
  }

  private scheduleReload(delay: number): void {
    clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => void this.load(), delay);
  }

  dispose(): void {
    clearTimeout(this.reloadTimer);
    this.disposables.forEach((disposable) => disposable.dispose());
  }
}

/** Runs the command with the script on stdin and resolves with stdout. */
function run(command: string[], cwd: string, script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`timed out after ${TIMEOUT_MS / 1000} s`));
    }, TIMEOUT_MS);

    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new Error(error.code === 'ENOENT' ? `command "${command[0]}" not found` : error.message));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (stdout.includes(DUMP_MARKER)) resolve(stdout);
      else reject(new Error(`exit code ${code}: ${(stderr || stdout).trim().split('\n').slice(-3).join(' ')}`));
    });
    child.stdin.on('error', () => undefined); // reported through close/error
    child.stdin.end(script);
  });
}
