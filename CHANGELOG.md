# Changelog

## 0.2.0

- Undefined and ambiguous steps are reported per Behat suite: the suites are read by running `behat.php` / `behat.dist.php` with PHP (`behat.php.command`, also via Docker), using the suite paths, tag and name filters, and contexts including their parent classes and traits.
- Go to definition offers the definition of every suite; hover shows which suite uses which definition.
- New settings: `behat.suites.enabled`, `behat.php.command`, `behat.configFile`, `behat.profile`.

## 0.1.0

- Gherkin highlighting for English and Dutch feature files.
- Go to step definition for Behat 4 `#[Given]`, `#[When]` and `#[Then]` attributes, with turnip and regex patterns converted the way Behat does.
- Warnings for undefined steps, errors for ambiguous steps, step argument highlighting and hover.
