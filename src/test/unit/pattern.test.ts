import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { compilePattern, isRegexPattern } from '../../pattern';

const matches = (pattern: string, text: string) => compilePattern(pattern).regex.test(text);

test('detects regex patterns like Behat does', () => {
  assert.equal(isRegexPattern('/^I have (\\d+) apples$/'), true);
  assert.equal(isRegexPattern('#^I visit "([^"]*)"$#i'), true);
  assert.equal(isRegexPattern('{^I am on the homepage$}'), true);
  assert.equal(isRegexPattern('I have :count apples'), false);
  assert.equal(isRegexPattern('/I am missing a delimiter'), false);
});

test('turnip placeholders match words, numbers and quoted strings', () => {
  const pattern = 'I have :count apples in :place';
  assert.ok(matches(pattern, 'I have 5 apples in basket'));
  assert.ok(matches(pattern, 'I have -1.5 apples in "the big basket"'));
  assert.ok(matches(pattern, "I have 5 apples in 'the basket'"));
  assert.ok(!matches(pattern, 'I have 5 apples in the big basket'));
});

test('turnip matching is case insensitive and anchored', () => {
  assert.ok(matches('I am logged in', 'i AM logged IN'));
  assert.ok(!matches('I am logged in', 'I am logged in as admin'));
});

test('turnip optional words and endings', () => {
  assert.ok(matches('I have :count apple(s)', 'I have 1 apple'));
  assert.ok(matches('I have :count apple(s)', 'I have 2 apples'));
  assert.ok(matches('I (really) like it', 'I really like it'));
  assert.ok(matches('I (really) like it', 'I like it'));
});

test('turnip alternatives', () => {
  const pattern = 'I click/press the button';
  assert.ok(matches(pattern, 'I click the button'));
  assert.ok(matches(pattern, 'I press the button'));
  assert.ok(!matches(pattern, 'I push the button'));
});

test('turnip alternatives of three words behave like Behat (only the first pair)', () => {
  const pattern = 'I click/press/tap the button';
  assert.ok(!matches(pattern, 'I click the button'));
  assert.ok(matches(pattern, 'I click/tap the button'));
});

test('turnip escapes regex characters in literal text', () => {
  assert.ok(matches('the total is $5.00 + tax?', 'the total is $5.00 + tax?'));
  assert.ok(!matches('the total is $5.00 + tax?', 'the total is $5x00 + tax'));
  assert.ok(matches('I see <b>bold</b> text', 'I see <b>bold</b> text'));
});

test('turnip captures only the value, not the quotes', () => {
  const { regex } = compilePattern('I search for :term');
  const match = regex.exec('I search for "behat steps"');
  assert.equal(match?.[1], 'behat steps');
});

test('PCRE regex with flags, named groups and identity escapes', () => {
  assert.ok(matches('/^I have (\\d+) apples?$/', 'I have 3 apples'));
  assert.ok(matches('/^I visit "(?P<url>[^"]+)"$/i', 'i VISIT "/home"'));
  assert.ok(matches('#^the response code is \\#(\\d+)$#', 'the response code is #200'));
  assert.ok(matches('/^I wait (\\d++) seconds?$/', 'I wait 10 seconds'));
  assert.ok(matches('/^(?>foo|bar) baz$/', 'bar baz'));
  assert.ok(matches('/^\\Aonly this\\z$/', 'only this'));
  assert.ok(matches('/^the name is (\\p{Lu}\\w+)$/u', 'the name is Émile'));
  assert.ok(matches('/^I fill in "([^"]*)" with:$/', 'I fill in "body" with:'));
  assert.ok(matches('/^a key\\: value$/', 'a key: value'));
});

test('PCRE x modifier strips whitespace and comments', () => {
  const pattern = `/^I \\s have \\s (\\d+) # amount
    \\s apples$/x`;
  assert.ok(matches(pattern, 'I have 4 apples'));
});

test('invalid patterns throw', () => {
  assert.throws(() => compilePattern('/^I have (\\d+ apples$/'));
});

test('turnip placeholders match unicode words like Behat /u does', () => {
  assert.ok(matches('my name is :name', 'my name is Émile'));
  assert.ok(matches('I have :count apple(s) in :place', 'I have 2 apples in Zürich'));
});
