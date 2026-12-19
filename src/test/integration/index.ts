/**
 * Integration test that runs inside VS Code against the example/ workspace:
 *   code --extensionDevelopmentPath=<repo> --extensionTestsPath=<repo>/out/test/integration/index.js <repo>/example
 * Results are written as JSON to $BEHAT_TEST_RESULT (default: <tmp>/behat-integration-result.json).
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { BehatExtensionApi } from '../../extension';

const results: Array<{ name: string; ok: boolean; error?: string }> = [];

async function check(name: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, error: (error as Error).stack ?? String(error) });
  }
}

async function waitFor<T>(probe: () => T | undefined | Promise<T | undefined>, what: string, timeout = 10000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const lineOf = (document: vscode.TextDocument, text: string) => {
  const index = document.getText().indexOf(text);
  assert.ok(index >= 0, `"${text}" not found in ${document.fileName}`);
  return document.positionAt(index).line;
};

const behatDiagnostics = (uri: vscode.Uri) => vscode.languages.getDiagnostics(uri).filter((d) => d.source === 'behat');

export async function run(): Promise<void> {
  const resultFile = process.env.BEHAT_TEST_RESULT ?? path.join(os.tmpdir(), 'behat-integration-result.json');
  try {
    await runChecks();
  } catch (error) {
    results.push({ name: 'setup', ok: false, error: (error as Error).stack ?? String(error) });
  }
  fs.writeFileSync(resultFile, JSON.stringify(results, null, 2));
  if (results.some((result) => !result.ok)) {
    throw new Error('Integration checks failed, see ' + resultFile);
  }
}

async function runChecks(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
  assert.ok(folder, 'open the example folder as workspace');

  // the isolated test profile has no PHP on the PATH; e.g. '["docker","run","--rm","-i","-v","${workspaceFolder}:/app:ro","-w","/app","composer:2","php"]'
  const phpCommand = process.env['BEHAT_TEST_PHP_COMMAND'];
  if (phpCommand) {
    await vscode.workspace.getConfiguration('behat').update('php.command', JSON.parse(phpCommand), vscode.ConfigurationTarget.Global);
  }

  const feature = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder, 'features/cart.feature'));
  await vscode.window.showTextDocument(feature);
  const contextUri = vscode.Uri.joinPath(folder, 'tests/Behat/ShopContext.php');
  const context = await vscode.workspace.openTextDocument(contextUri);

  const extension = vscode.extensions.all.find((candidate) => candidate.packageJSON.name === 'behat-support');
  assert.ok(extension, 'extension is loaded');
  const api = (await extension.activate()) as BehatExtensionApi;
  await api.ready;
  await api.suites.load();

  await check('reads the suites from behat.php', async () => {
    const suites = api.suites.suitesFor(vscode.workspace.workspaceFolders![0]);
    assert.deepEqual(
      suites?.map((suite) => [suite.name, suite.paths, suite.contexts]),
      [['default', ['features'], ['App\\Tests\\Behat\\ShopContext']]],
    );
  });

  await check('.feature files use the gherkin language', async () => {
    assert.equal(feature.languageId, 'gherkin');
  });

  await check('indexes the step definitions of the example', async () => {
    assert.equal(api.index.definitions.length, 9);
  });

  await check('go to definition jumps to the method', async () => {
    const line = lineOf(feature, 'When I add pear in the cart');
    const links = await vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink>>(
      'vscode.executeDefinitionProvider',
      feature.uri,
      new vscode.Position(line, 15),
    );
    assert.equal(links.length, 1);
    const link = links[0] as vscode.LocationLink;
    assert.equal(link.targetUri.fsPath, contextUri.fsPath);
    assert.equal(link.targetRange.start.line, lineOf(context, 'function iAddProductInTheCart'));
    assert.equal(context.getText(link.targetSelectionRange), 'iAddProductInTheCart');
    assert.equal(feature.getText(link.originSelectionRange), 'I add pear in the cart');
  });

  await check('go to definition works for Dutch steps', async () => {
    const dutch = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(folder, 'features/winkelwagen.feature'));
    const line = lineOf(dutch, 'Dan the cart contains 2 items');
    const links = await vscode.commands.executeCommand<vscode.LocationLink[]>(
      'vscode.executeDefinitionProvider',
      dutch.uri,
      new vscode.Position(line, 10),
    );
    assert.equal(links.length, 1);
    assert.equal(links[0].targetRange.start.line, lineOf(context, 'function theCartContainsItems'));
  });

  await check('warns only about the undefined step', async () => {
    const diagnostics = await waitFor(() => {
      const found = behatDiagnostics(feature.uri);
      return found.length > 0 ? found : undefined;
    }, 'diagnostics');
    assert.deepEqual(
      diagnostics.map((d) => [d.range.start.line, d.message, d.severity]),
      [[lineOf(feature, 'I am logged in as'), 'Undefined step in suite "default": I am logged in as "frank"', vscode.DiagnosticSeverity.Warning]],
    );
  });

  await check('hover shows the matching method', async () => {
    const line = lineOf(feature, 'Then the cart contains 4 items');
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      'vscode.executeHoverProvider',
      feature.uri,
      new vscode.Position(line, 15),
    );
    const text = hovers
      .flatMap((hover) => hover.contents)
      .map((content) => (typeof content === 'string' ? content : content.value))
      .join('\n');
    assert.match(text, /ShopContext::theCartContainsItems\(\)/);
    assert.match(text, /items\?\$\//);
  });

  await check('step arguments are marked as parameters', async () => {
    const tokens = await vscode.commands.executeCommand<vscode.SemanticTokens>(
      'vscode.provideDocumentSemanticTokens',
      feature.uri,
    );
    const decoded: string[] = [];
    let line = 0;
    let character = 0;
    for (let i = 0; i < tokens.data.length; i += 5) {
      line += tokens.data[i];
      character = tokens.data[i] === 0 ? character + tokens.data[i + 1] : tokens.data[i + 1];
      decoded.push(feature.lineAt(line).text.substr(character, tokens.data[i + 2]));
    }
    assert.deepEqual(decoded.slice(0, 5), ['2', 'pear', 'apple', '4', '2.25']);
    assert.ok(decoded.includes('Please deliver after 18:00'));
  });

  await check('index follows unsaved edits in the context class', async () => {
    const edit = new vscode.WorkspaceEdit();
    const insertAt = new vscode.Position(lineOf(context, '    #[BeforeScenario]'), 0);
    edit.insert(
      contextUri,
      insertAt,
      "    #[Given('I am logged in as :name')]\n    public function iAmLoggedInAs(string $name): void\n    {\n    }\n\n",
    );
    assert.ok(await vscode.workspace.applyEdit(edit));

    await waitFor(() => (behatDiagnostics(feature.uri).length === 0 ? true : undefined), 'warning to disappear');

    await vscode.window.showTextDocument(context);
    await vscode.commands.executeCommand('workbench.action.files.revert');
    await waitFor(() => (behatDiagnostics(feature.uri).length === 1 ? true : undefined), 'warning to return');
  });

  await check('reports ambiguous steps as errors', async () => {
    const edit = new vscode.WorkspaceEdit();
    const lastLine = feature.lineCount - 1;
    edit.insert(feature.uri, new vscode.Position(lastLine, feature.lineAt(lastLine).text.length), '\n    Then the note says nothing\n');
    assert.ok(await vscode.workspace.applyEdit(edit));
    const ambiguous = await waitFor(() => {
      const found = behatDiagnostics(feature.uri).filter((d) => d.code === 'ambiguous-step');
      return found.length > 0 ? found : undefined;
    }, 'ambiguous diagnostic');
    assert.equal(ambiguous[0].severity, vscode.DiagnosticSeverity.Error);
    assert.match(ambiguous[0].message, /in suite "default", it matches 2 definitions: ShopContext::theNoteSays\(\), ShopContext::theNoteSays\(\)/);
    await vscode.window.showTextDocument(feature);
    await vscode.commands.executeCommand('workbench.action.files.revert');
  });
}
