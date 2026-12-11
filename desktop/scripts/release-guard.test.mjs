import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from './release-guard.mjs';

const sha = 'a'.repeat(40);
const check = (overrides) =>
  evaluate({ ref: 'desktop-v0.1.0', sha, isTag: true, version: '0.1.0', firstParent: ['b'.repeat(40), sha], workflowRef: 'refs/heads/desktop/local-application', ...overrides });

test('a first-parent tag with the matching version passes', () => assert.deepEqual(check({}), []));

test('a first-parent commit passes without a tag', () => assert.deepEqual(check({ ref: sha, isTag: false }), []));

test('a commit that is not on the first-parent history fails (feature branch, or main merged in)', () => {
  assert.match(check({ firstParent: ['b'.repeat(40)] })[0], /not on the first-parent history/);
});

test('a tag that differs from the package.json version fails', () => {
  assert.match(check({ ref: 'desktop-v0.2.0' })[0], /does not match/);
});

test('a preview tag matches a preview version', () => {
  assert.deepEqual(check({ ref: 'desktop-v0.2.0-preview.1', version: '0.2.0-preview.1' }), []);
});

test('a run started from another branch fails', () => {
  assert.match(check({ workflowRef: 'refs/heads/feature' })[0], /not desktop\/local-application/);
});

test('a branch name, an abbreviated commit or an option-like value is refused', () => {
  for (const ref of ['main', 'abc1234', '--upload-pack=x']) assert.match(check({ ref, isTag: false })[0], /neither a 40-character commit nor/);
});

test('a ref that names no commit fails', () => assert.match(check({ sha: '' }).at(-1), /does not name a commit/));
