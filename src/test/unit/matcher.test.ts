import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { parseFeature } from '../../gherkin';
import { indexDefinition, matchStep, StepProblem, SuiteScope } from '../../matcher';
import { suiteRunsScenario } from '../../suites';
import { StepDefinition } from '../../php';

const definition = (pattern: string, methodName = 'step'): StepDefinition => ({
  keyword: 'Given',
  pattern,
  className: 'FeatureContext',
  methodName,
  methodPosition: { line: 0, character: 0 },
  patternPosition: { line: 0, character: 0 },
});

const texts = (problems: StepProblem[]) => problems.map((problem) => problem.text);

const definitions = [
  indexDefinition(definition('I have :count apple(s)', 'apples'), 'a.php'),
  indexDefinition(definition('/^I add "([^"]*)" to the cart$/', 'add'), 'a.php'),
  indexDefinition(definition('I am on :page', 'onPage'), 'a.php'),
  indexDefinition(definition('I am on the homepage', 'homepage'), 'a.php'),
  indexDefinition(definition('/^I am on (.*)$/', 'anywhere'), 'a.php'),
  indexDefinition(definition('/^broken (regex$/', 'broken'), 'a.php'),
];

const feature = `# language: en
@shop
Feature: Cart
  Background:
    Given I have 2 apples

  Scenario: Add a product
    When I add "pear" to the cart
    And I remove everything
    * I am on "the homepage"
    """
    Given this is a doc string
    """

  Scenario Outline: Count
    Given I have <amount> apples
    When I add "<product>" to the cart

    Examples:
      | amount | product |
      | 1      | kiwi    |
      | many apples | plum |
`;

test('parses steps, keywords and text positions', () => {
  const { steps } = parseFeature(feature);
  assert.deepEqual(
    steps.map((s) => [s.line, s.keyword, s.text]),
    [
      [4, 'Given', 'I have 2 apples'],
      [7, 'When', 'I add "pear" to the cart'],
      [8, 'And', 'I remove everything'],
      [9, '*', 'I am on "the homepage"'],
      [15, 'Given', 'I have <amount> apples'],
      [16, 'When', 'I add "<product>" to the cart'],
    ],
  );
  assert.equal(steps[1].textStart, 9);
  assert.equal(steps[4].scenario?.examples.length, 2);
});

test('matches defined, undefined and outline steps', () => {
  const { steps } = parseFeature(feature);
  const results = steps.map((step) => matchStep(step, definitions));

  assert.deepEqual(results[0].definitions.map((d) => d.methodName), ['apples']);
  assert.deepEqual(results[0].parameters, [{ start: 7, end: 8 }]);

  assert.deepEqual(results[1].parameters, [{ start: 7, end: 11 }]);

  assert.deepEqual(texts(results[2].undefinedSteps), ['I remove everything']);

  // outline: second row does not match the turnip pattern
  assert.deepEqual(texts(results[4].undefinedSteps), ['I have many apples apples']);
  assert.deepEqual(results[4].parameters, []);
  assert.deepEqual(texts(results[5].undefinedSteps), []);
});

test('reports ambiguous steps', () => {
  const step = parseFeature('Feature: x\n  Scenario: y\n    Given I am on the homepage\n').steps[0];
  const result = matchStep(step, definitions);
  assert.deepEqual(result.definitions.map((d) => d.methodName).sort(), ['anywhere', 'homepage']);
  assert.deepEqual(texts(result.ambiguousSteps), ['I am on the homepage']);
});

test('keeps the conversion error of invalid patterns', () => {
  assert.match(definitions[5].error ?? '', /Cannot convert regex pattern/);
});

test('reads Dutch feature files', () => {
  const { language, steps } = parseFeature(`# language: nl
Functionaliteit: Winkelwagen
  Abstract Scenario: Tellen
    Gegeven I have <aantal> apples
    Als I add "peer" to the cart
    En I am on the homepage

    Voorbeelden:
      | aantal |
      | 3      |
`);
  assert.equal(language, 'nl');
  assert.deepEqual(steps.map((s) => s.keyword), ['Gegeven', 'Als', 'En']);
  assert.deepEqual(texts(matchStep(steps[0], definitions).undefinedSteps), []);
});

const contextDefinition = (pattern: string, className: string, methodName: string) =>
  indexDefinition({ ...definition(pattern, methodName), className }, className + '.php');

const shared = contextDefinition('the customer has an account :name', 'Shared\\AccountContext', 'hasAccount');
const behaviourList = contextDefinition('the customer lists the orders of :name', 'Behaviour\\ReadContext', 'list');
const endToEndList = contextDefinition('the customer lists the orders of :name', 'EndToEnd\\ReadContext', 'list');
const behaviourOnly = contextDefinition('the projection is rebuilt', 'Behaviour\\ReadContext', 'rebuild');
const allContextDefinitions = [shared, behaviourList, endToEndList, behaviourOnly];

const scope = (name: string, tags: string, defs: typeof allContextDefinitions): SuiteScope => ({
  name,
  definitions: defs,
  runs: (scenarioTags, scenarioTitle) =>
    suiteRunsScenario({ name, paths: [], contexts: [], filters: { tags } }, scenarioTags, 'Orders', scenarioTitle),
});
const suites = [
  scope('endToEnd', '~@onlyBehaviour', [shared, endToEndList]),
  scope('behaviour', '~@onlyEndToEnd', [shared, behaviourList, behaviourOnly]),
];

const sharedFeature = parseFeature(`Feature: Orders
  Background:
    Given the customer has an account "Alice"

  Scenario: List
    When the customer lists the orders of "Alice"

  @onlyBehaviour
  Scenario: Projection
    When the projection is rebuilt

  Scenario Outline: Only some rows in behaviour
    When the projection is rebuilt <x>

    @onlyBehaviour
    Examples:
      | x |
      | 1 |
`);

test('a step defined once per suite is not ambiguous', () => {
  const list = matchStep(sharedFeature.steps[1], allContextDefinitions, suites);
  assert.deepEqual(list.ambiguousSteps, []);
  assert.deepEqual(list.undefinedSteps, []);
  assert.deepEqual(
    list.definitions.map((d) => [d.className, list.suites.get(d)]),
    [
      ['EndToEnd\\ReadContext', ['endToEnd']],
      ['Behaviour\\ReadContext', ['behaviour']],
    ],
  );
});

test('a step defined twice within one suite is ambiguous for that suite', () => {
  const duplicated = [...suites, scope('broken', '', [behaviourList, endToEndList])];
  const result = matchStep(sharedFeature.steps[1], allContextDefinitions, duplicated);
  assert.deepEqual(result.ambiguousSteps.map((p) => [p.suite, p.definitions.length]), [['broken', 2]]);
});

test('tag filters decide which suites must define a step', () => {
  const projection = matchStep(sharedFeature.steps[2], allContextDefinitions, suites);
  assert.deepEqual(projection.undefinedSteps, []);

  const withoutBehaviour = matchStep(sharedFeature.steps[2], allContextDefinitions, [suites[0]]);
  // no suite runs the scenario: fall back to all definitions without ambiguity checks
  assert.deepEqual(withoutBehaviour.undefinedSteps, []);
});

test('Examples tags count for the suite filter', () => {
  const result = matchStep(sharedFeature.steps[3], allContextDefinitions, suites);
  assert.deepEqual(result.undefinedSteps.map((p) => [p.suite, p.text]), [['behaviour', 'the projection is rebuilt 1']]);
});

test('background steps are checked for the suites of every scenario', () => {
  const background = sharedFeature.steps[0];
  assert.deepEqual(background.scenario?.scenarios.length, 3);
  const result = matchStep(background, allContextDefinitions, [scope('empty', '', [])]);
  assert.deepEqual(result.undefinedSteps.map((p) => p.suite), ['empty']);
});

test('without suite information duplicates are ambiguous', () => {
  const result = matchStep(sharedFeature.steps[1], allContextDefinitions);
  assert.equal(result.ambiguousSteps.length, 1);
  assert.equal(result.ambiguousSteps[0].suite, undefined);
});
