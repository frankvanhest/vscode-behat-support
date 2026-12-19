import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mayContainStepDefinitions, parseStepDefinitions } from '../../php';

const context = `<?php

declare(strict_types=1);

namespace App\\Tests\\Behat;

use Behat\\Behat\\Context\\Context;
use Behat\\Step\\Given;
use Behat\\Step\\Then;
use Behat\\Step\\When;
use Behat\\Hook\\BeforeScenario;

final class ShopContext implements Context
{
    private array $cart = [];

    #[BeforeScenario]
    public function reset(): void
    {
        $this->cart = []; // #[Given('not a step')]
    }

    #[Given('I have :count apple(s)')]
    #[Given(pattern: 'there is/are :count apple(s)')]
    public function iHaveApples(int $count): void
    {
    }

    /**
     * #[When('a docblock is not an attribute')]
     */
    #[When("/^I (?:add|put) \\"([^\\"]*)\\" in the cart$/")]
    public function iAdd(string $product): void
    {
        $label = 'Given';
    }

    #[Then('the cart contains ' . ':count items'), \\Behat\\Step\\When('I check the cart')]
    public function cartContains(int $count = 0): void
    {
    }

    #[Then(self::PATTERN)]
    public function notSupported(): void
    {
    }

    public function helper(): string
    {
        return <<<'TXT'
            #[Then('inside a nowdoc')]
            TXT;
    }
}
`;

test('finds step attributes with their class, method and positions', () => {
  const definitions = parseStepDefinitions(context);

  assert.deepEqual(
    definitions.map((d) => [d.keyword, d.pattern, d.methodName]),
    [
      ['Given', 'I have :count apple(s)', 'iHaveApples'],
      ['Given', 'there is/are :count apple(s)', 'iHaveApples'],
      ['When', '/^I (?:add|put) "([^"]*)" in the cart$/', 'iAdd'],
      ['Then', 'the cart contains :count items', 'cartContains'],
      ['When', 'I check the cart', 'cartContains'],
    ],
  );

  const first = definitions[0];
  assert.equal(first.className, 'App\\Tests\\Behat\\ShopContext');
  assert.deepEqual(first.methodPosition, { line: 24, character: 20 });
  assert.deepEqual(first.patternPosition, { line: 22, character: 12 });
});

test('handles single quoted escapes and files without namespace', () => {
  const source = `<?php
class FeatureContext {
    #[Given('I\\'m on the \\\\ page')]
    public function onPage() {}
}`;
  const [definition] = parseStepDefinitions(source);
  assert.equal(definition.pattern, "I'm on the \\ page");
  assert.equal(definition.className, 'FeatureContext');
});

test('pre-check skips files without step attributes', () => {
  assert.equal(mayContainStepDefinitions('<?php class Foo {}'), false);
  assert.equal(mayContainStepDefinitions(context), true);
});
