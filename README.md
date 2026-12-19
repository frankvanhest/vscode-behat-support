# Behat Support for VS Code

PHPStorm-style Behat support for Behat 4 projects.

- **Highlighting** of `.feature` files: keywords, tags, tables, doc strings, `<placeholders>`, strings and numbers.
- **Go to step definition**: Ctrl/Cmd+click or F12 on a step jumps to the method in your context class.
- **Undefined steps** get a warning, **ambiguous steps** (matching more than one definition) an error, just like `behat` would report them. Scenario Outline steps are checked for every Examples row.
- **Step arguments** are highlighted as parameters once the step matches a definition.
- **Hover** over a step to see the matching method and pattern.
- The index updates while you type in your context classes, no save or reload needed.

English and Dutch (`# language: nl`) feature files are supported.

## Installation

The extension is not in the VS Code Marketplace (yet). Download `behat-support-<version>.vsix` from the [latest release](https://github.com/frankvanhest/vscode-behat-support/releases/latest) and install it:

```bash
code --install-extension behat-support-0.2.0.vsix
```

Or in VS Code: **Extensions** view → `···` menu → **Install from VSIX…**. Installing a newer `.vsix` the same way updates the extension.

If PHP does not run on your machine directly (for example only in Docker), set `behat.php.command`, see [Suites](#suites).

## How step definitions are found

All PHP files matching `behat.stepDefinitions.include` (default `**/*.php`, without `vendor/`, `node_modules/` and `var/`) are scanned for Behat 4 step attributes:

```php
use Behat\Step\Given;
use Behat\Step\When;
use Behat\Step\Then;

#[Given('I have :count apple(s)')]            // turnip pattern
#[When('I add/put :product in the cart')]     // alternatives
#[Then('/^the cart contains (\d+) items?$/')] // regex pattern
```

Turnip and regex patterns are converted exactly the way Behat 4 does it (including `/iu` matching of turnip placeholders), so what the editor marks as undefined is what Behat reports as undefined.

To use step definitions from a package, add its path explicitly, for example:

```json
"behat.stepDefinitions.include": ["**/*.php", "vendor/acme/behat-contexts/src/**/*.php"]
```

Patterns pointing into `vendor/` are not affected by the exclude setting.

## Suites

Behat only reports a step as ambiguous when it matches more than one definition **within the same suite**. To do the same, the extension runs `behat.php` / `behat.dist.php` with PHP (contexts are often computed at runtime) and then checks every step per suite, using:

- the suite `paths`: which feature files the suite runs;
- the suite `filters` (`tags` and `name`): which scenarios it runs, with tags of the feature, rule, scenario and Examples table;
- the suite `contexts`, including their parent classes and traits: which step definitions it can use.

So a step defined in a context of suite `endToEnd` and again in a context of suite `behaviour` is fine, while two definitions within one suite give an error that names the suite. Go to definition offers the definition of every suite; hover shows which suite uses which definition.

PHP is started with the workspace folder as working directory and receives a small script on stdin. When PHP runs in Docker, point `behat.php.command` at your container (its working directory must be the project root, or add `-w`):

```json
"behat.php.command": ["docker", "exec", "-i", "my-php-container", "php"]
```

`${workspaceFolder}` in the command is replaced by the folder path, e.g. for `docker run -v ${workspaceFolder}:/app`. Note that `docker exec` into a running container is much faster than starting a new one with `docker run`.

Without a working PHP command the extension falls back to matching against all step definitions (and says so in the **Behat** output channel), which reports steps defined in several suites as ambiguous.

## Settings

| Setting | Default | |
|---|---|---|
| `behat.suites.enabled` | `true` | Read suites from the Behat configuration |
| `behat.php.command` | `["php"]` | Command that runs PHP, e.g. via `docker exec -i` |
| `behat.configFile` | `""` | Config file; empty means `behat.php`, then `behat.dist.php` |
| `behat.profile` | `default` | Profile whose suites are used |
| `behat.stepDefinitions.include` | `["**/*.php"]` | Globs of PHP files to scan |
| `behat.stepDefinitions.exclude` | `**/{vendor,node_modules,var,.git}/**` | Glob of files to skip |
| `behat.diagnostics.undefinedSteps` | `true` | Warn about undefined steps |
| `behat.diagnostics.ambiguousSteps` | `true` | Report ambiguous steps |

Command: **Behat: Re-index step definitions**. The **Behat** output channel shows how many definitions were indexed.

## Known limitations

- Suite filters on `role` are ignored.
- Patterns built from constants (`#[Given(self::PATTERN)]`) are skipped.
- Only English and Dutch Gherkin keywords are recognised.

## Development

```bash
npm install
npm test          # unit tests
npm run package   # builds behat-support-<version>.vsix
```

`example/` is a small Behat 4 project (`composer install`, then `vendor/bin/behat`) used by the integration test, which runs inside a real VS Code and writes its results to `$BEHAT_TEST_RESULT` (default: a JSON file in the temp directory). Run `composer install` in `example/` first; set `BEHAT_TEST_PHP_COMMAND` (a JSON array) when PHP is not on your `PATH`:

```bash
BEHAT_TEST_PHP_COMMAND='["docker","exec","-i","-w","/example","my-php-container","php"]' \
  code --extensionDevelopmentPath="$PWD" --extensionTestsPath="$PWD/out/test/integration/index.js" "$PWD/example"
```

## Releasing

Push a tag `v<version>` matching the version in `package.json`; the release workflow builds the `.vsix` and attaches it to a GitHub release.

## License

MIT
