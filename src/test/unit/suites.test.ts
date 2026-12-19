import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { parsePhpFile } from '../../php';
import {
  expandContextClasses,
  matchesNameFilter,
  matchesTagFilter,
  parseDumpOutput,
  resolveSuites,
  suiteContainsFile,
} from '../../suites';

const dump = {
  root: '/app',
  base: '/app',
  config: {
    default: {
      extensions: { SymfonyExtension: [] },
      suites: {
        endToEnd: {
          paths: ['%paths.base%/features/Scenarios'],
          filters: { tags: '~@onlyBehaviour' },
          contexts: ['App\\Features\\EndToEnd\\ReadContext', 'App\\Features\\Shared\\CollectionContext'],
        },
        behaviour: {
          paths: ['%paths.base%/features/Scenarios/'],
          filters: { tags: '~@onlyEndToEnd' },
          contexts: [{ 'App\\Features\\Behaviour\\ReadContext': ['arg'] }, '\\App\\Features\\Shared\\CollectionContext'],
        },
      },
    },
    'deploy-smoke': {
      suites: {
        endToEnd: false,
        behaviour: false,
        deploySmoke: { paths: ['/app/features/DeploySmoke'], filters: { tags: '@deploy-smoke' }, contexts: [] },
      },
    },
  },
};

test('resolves the suites of the default profile', () => {
  assert.deepEqual(resolveSuites(dump), [
    {
      name: 'endToEnd',
      paths: ['features/Scenarios'],
      filters: { tags: '~@onlyBehaviour', name: undefined },
      contexts: ['App\\Features\\EndToEnd\\ReadContext', 'App\\Features\\Shared\\CollectionContext'],
    },
    {
      name: 'behaviour',
      paths: ['features/Scenarios'],
      filters: { tags: '~@onlyEndToEnd', name: undefined },
      contexts: ['App\\Features\\Behaviour\\ReadContext', 'App\\Features\\Shared\\CollectionContext'],
    },
  ]);
});

test('named profiles inherit default suites unless disabled', () => {
  assert.deepEqual(
    resolveSuites(dump, 'deploy-smoke').map((suite) => [suite.name, suite.paths]),
    [['deploySmoke', ['features/DeploySmoke']]],
  );
});

test('suites without paths use features/', () => {
  const [suite] = resolveSuites({ root: '/p', base: '/p', config: { default: { suites: { default: { contexts: ['FeatureContext'] } } } } });
  assert.deepEqual(suite.paths, ['features']);
  assert.ok(suiteContainsFile(suite, 'features/a/b.feature'));
  assert.ok(!suiteContainsFile(suite, 'features2/b.feature'));
});

test('reads the dump after other output', () => {
  const parsed = parseDumpOutput('Deprecated: something\n<<<BEHAT-SUITES>>>{"root":"/app","base":"/app","config":[]}');
  assert.equal(parsed.root, '/app');
});

test('tag filters follow Behat semantics', () => {
  assert.ok(matchesTagFilter('~@onlyBehaviour', ['@cart']));
  assert.ok(!matchesTagFilter('~@onlyBehaviour', ['@cart', '@onlyBehaviour']));
  assert.ok(matchesTagFilter('@a,@b', ['@b']));
  assert.ok(!matchesTagFilter('@a&&@b', ['@b']));
  assert.ok(matchesTagFilter('@a&&~@b', ['@a']));
  assert.ok(matchesTagFilter('wip', ['@wip']));
  assert.ok(matchesTagFilter('', []));
});

test('name filters match feature or scenario titles', () => {
  assert.ok(matchesNameFilter('cart', 'Shopping cart', 'Add'));
  assert.ok(matchesNameFilter('/^add/i', 'Shopping', 'Adding products'));
  assert.ok(!matchesNameFilter('remove', 'Shopping cart', 'Add'));
});

test('context classes include parents and traits', () => {
  const { classes } = parsePhpFile(`<?php
namespace App\\Features;

use App\\Base\\AbstractContext as Base;
use App\\Steps\\{CartSteps, PriceSteps as Prices};

final class ShopContext extends Base
{
    use CartSteps, Prices;
    use LocalTrait {
        foo as bar;
    }

    public function x(): void
    {
        $f = function () use ($y) { return $y; };
    }
}
`);
  assert.deepEqual(classes, [
    {
      name: 'App\\Features\\ShopContext',
      parent: 'App\\Base\\AbstractContext',
      traits: ['App\\Steps\\CartSteps', 'App\\Steps\\PriceSteps', 'App\\Features\\LocalTrait'],
    },
  ]);

  const map = new Map(
    [
      ...classes,
      { name: 'App\\Base\\AbstractContext', parent: 'App\\Base\\Root', traits: [] },
      { name: 'App\\Steps\\CartSteps', parent: undefined, traits: ['App\\Steps\\Nested'] },
    ].map((info) => [info.name.toLowerCase(), info]),
  );
  assert.deepEqual(
    [...expandContextClasses(['App\\Features\\ShopContext'], map)].sort(),
    [
      'app\\base\\abstractcontext',
      'app\\base\\root',
      'app\\features\\localtrait',
      'app\\features\\shopcontext',
      'app\\steps\\cartsteps',
      'app\\steps\\nested',
      'app\\steps\\pricesteps',
    ],
  );
});
