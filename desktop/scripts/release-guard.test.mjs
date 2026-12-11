import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REQUIRED_CHECKS, evaluate } from './release-guard.mjs';

const passing = REQUIRED_CHECKS.map((name) => ({ name, conclusion: 'success' }));
const check = (overrides) =>
  evaluate({ tag: 'desktop-v0.1.0', sha: 'aaa', version: '0.1.0', firstParent: ['bbb', 'aaa'], checkRuns: passing, ...overrides });

test('a first-parent commit with the matching version and green checks passes', () => assert.deepEqual(check({}), []));

test('a commit that is not on the first-parent history fails (feature branch, or main merged in)', () => {
  assert.match(check({ firstParent: ['bbb'] })[0], /not on the first-parent history/);
});

test('a tag that differs from the package.json version fails', () => {
  assert.match(check({ tag: 'desktop-v0.2.0' })[0], /does not match/);
});

test('a preview tag matches a preview version', () => {
  assert.deepEqual(check({ tag: 'desktop-v0.2.0-preview.1', version: '0.2.0-preview.1' }), []);
});

test('each required check must have succeeded', () => {
  const failures = check({ checkRuns: [{ name: 'CI Gate', conclusion: 'success' }, { name: 'Desktop Gate', conclusion: 'failure' }] });
  assert.equal(failures.length, 2);
  assert.match(failures.join(), /Journey Gate.*Desktop Gate|Desktop Gate.*Journey Gate/);
});
