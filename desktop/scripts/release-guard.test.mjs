import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { commitHasFile, evaluate } from './release-guard.mjs';

const sha = 'a'.repeat(40);
const check = (overrides) =>
  evaluate({ ref: 'desktop-v0.1.0', sha, isTag: true, version: '0.1.0', firstParent: ['b'.repeat(40), sha], workflowRef: 'refs/heads/desktop/local-application', hasDesktopApp: true, ...overrides });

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

test('a commit on the first-parent history without desktop/package.json fails (a commit from before the desktop application)', () => {
  const failures = check({ ref: sha, isTag: false, hasDesktopApp: false });
  assert.equal(failures.length, 1, 'only the missing application is reported: the history check still passes');
  assert.match(failures[0], /does not contain desktop\/package\.json/);
});

test('a missing answer about the desktop application counts as no', () => {
  assert.match(check({ ref: sha, isTag: false, hasDesktopApp: undefined })[0], /does not contain desktop\/package\.json/);
});

test('a tag on such a commit fails on both counts', () => {
  const failures = check({ hasDesktopApp: false, version: undefined });
  assert.ok(failures.some((f) => /does not contain desktop\/package\.json/.test(f)));
  assert.ok(failures.some((f) => /does not match/.test(f)));
});

test('in a real repository, the commit before desktop/package.json existed is on the first-parent history and refused', () => {
  const repo = mkdtempSync(join(tmpdir(), 'release-guard-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'test');
    writeFileSync(join(repo, 'README.md'), 'web only\n');
    git('add', '.');
    git('commit', '-q', '-m', 'before the desktop application');
    const before = git('rev-parse', 'HEAD');
    mkdirSync(join(repo, 'desktop'));
    writeFileSync(join(repo, 'desktop', 'package.json'), '{"version":"0.1.0"}\n');
    git('add', '.');
    git('commit', '-q', '-m', 'the desktop application');
    const after = git('rev-parse', 'HEAD');
    const firstParent = git('rev-list', '--first-parent', 'HEAD').split('\n');
    assert.deepEqual(firstParent, [after, before], 'both commits are on the first-parent history');
    assert.equal(commitHasFile(before, 'desktop/package.json', repo), false);
    assert.equal(commitHasFile(after, 'desktop/package.json', repo), true);
    const guard = (sha) =>
      evaluate({ ref: sha, sha, isTag: false, version: '0.1.0', firstParent, workflowRef: 'refs/heads/desktop/local-application', hasDesktopApp: commitHasFile(sha, 'desktop/package.json', repo) });
    assert.deepEqual(guard(after), []);
    assert.match(guard(before)[0], /does not contain desktop\/package\.json/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
