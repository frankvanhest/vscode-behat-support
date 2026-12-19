# AGENTS.md

Guidance for AI coding agents working on this repository. User-facing documentation lives in `README.md`.

## Project

A VS Code extension (`behat-support`) that adds Behat 4 support for `.feature` files: Gherkin highlighting, go to step definition, hover, parameter highlighting, and diagnostics for undefined and ambiguous steps, checked per Behat suite.

It targets **Behat 4 only**:

- Step definitions come only from PHP attributes `#[Given]`, `#[When]`, `#[Then]` in the namespace `Behat\Step`. Annotations (`@Given` in docblocks) are not supported.
- Configuration is only `behat.php` / `behat.dist.php`, built with `Behat\Config\Config`. There is no YAML config.

## Layout

| Path | Purpose |
| --- | --- |
| `src/extension.ts` | Activation, `FeatureAnalyzer`, and the definition, hover, semantic-token and diagnostic providers |
| `src/gherkin.ts` | Feature file parser (steps, scenarios, backgrounds, rules, Examples, tags) and the `en`/`nl` dialects |
| `src/php.ts` | PHP tokenizer and parser: step attributes, `use` imports, classes, parents and traits |
| `src/pattern.ts` | Turnip and regex step patterns converted to JavaScript `RegExp` |
| `src/matcher.ts` | Matching steps against definitions per suite; undefined/ambiguous detection |
| `src/suites.ts` | Suite resolution from a dumped `behat.php` (profiles, paths, filters, contexts) |
| `src/suiteConfig.ts` | Runs PHP (`behat.php.command`) to dump the Behat config, per workspace folder |
| `src/stepIndex.ts` | Workspace index of step definitions and classes, with file watchers |
| `syntaxes/gherkin.tmLanguage.json` | TextMate grammar |
| `src/test/unit/` | Unit tests (`node:test`) |
| `src/test/integration/index.ts` | Integration test that runs inside a real VS Code against `example/` |
| `example/` | Small Behat 4 project used by the integration test |

## Commands

```bash
npm ci
npm run compile   # tsc -p .
npm test          # compile + unit tests
npm run package   # builds behat-support-<version>.vsix
```

If Node or PHP is not installed on the host, run them in Docker, for example `node:22-alpine` for npm and `composer:2` for PHP/Composer in `example/`. See `README.md` for running the integration test.

## Conventions

- TypeScript, `strict`, CommonJS, ES2022. No runtime dependencies: keep it that way, and add dev dependencies only when needed.
- Match Behat's behaviour exactly, not an approximation of it. When changing pattern conversion, matching, tag/name filters or suite resolution, check against Behat 4's own source (`vendor/behat/behat` in `example/`) and, where possible, against real Behat output.
  - Turnip patterns compile to `/^...$/iu`; with `u`, `\w` and `\d` match Unicode, so `pattern.ts` adds Unicode classes.
  - Turnip alternatives are replaced pairwise, as Behat does: `a/b/c` becomes `(?:a|b)/c`.
  - The step keyword is ignored when matching. Ambiguity counts per suite: the same step defined in two suites is not ambiguous.
- Add or update unit tests for every behaviour change. Test fixtures must stay neutral: no names or data from private projects.
- New Gherkin dialects need changes in `src/gherkin.ts` (`DIALECTS`), the grammar and `language-configuration.json`.
- Settings are declared in `package.json` under `contributes.configuration`; document new ones in the Settings table in `README.md`.

## Commits and releases

- Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, ...), in English.
- Releasing: bump `version` in `package.json`, add a section to `CHANGELOG.md`, merge to `main`, then push a tag `v<version>`. The release workflow checks that the tag matches `package.json`, builds the `.vsix` and creates a GitHub release with the changelog section as notes.
