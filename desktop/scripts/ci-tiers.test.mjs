import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { classify } from './ci-tiers.mjs';

const t = (files, opts) => classify(files, opts);

test('documentation only: nothing but the dependency check', () => {
  assert.deepEqual(t(['docs/guide.md', 'README.md']), { shell: false, app: false, package: false, staged: false });
});
test('ordinary frontend and backend code: staged package on Linux, no packaged app', () => {
  for (const f of ['frontend/src/components/X.tsx', 'backend/src/main/kotlin/com/chessprobe/service/X.kt', 'backend/src/test/kotlin/X.kt', '.github/workflows/ci.yml'])
    assert.deepEqual(t([f]), { shell: false, app: true, package: false, staged: true }, f);
});
test('anything packaged, or driving the packaged journeys, needs the packaged app', () => {
  for (const f of [
    'frontend/src/desktop/desktopMode.ts', 'backend/src/main/kotlin/com/chessprobe/desktop/DesktopPaths.kt', 'backend/src/main/resources/application.yml',
    'backend/src/main/resources/db/sqlite/V1__baseline.sql', 'frontend/journeys/happy/walks.ts', 'frontend/journeys/support/journeyEnv.ts', 'frontend/package-lock.json',
    'frontend/next.config.ts', 'backend/build.gradle.kts', 'backend/gradle/wrapper/gradle-wrapper.properties', 'desktop/package.json', 'desktop/scripts/ci-tiers.mjs',
    'licenses/policy.json', 'LICENSE', 'API_CONTRACT.md', '.github/workflows/desktop.yml', '.github/workflows/desktop-release.yml',
  ])
    assert.deepEqual([t([f]).package, t([f]).staged], [true, false], f);
});
test('an unknown path fails safe to the full packaged build', () => {
  for (const f of ['Makefile', 'newtool/x.sh', 'backend/Dockerfile', 'frontend/journeys/desktop/new.spec.ts']) assert.equal(t([f]).package, true, f);
});
test('one packaging file in an ordinary change decides', () => {
  assert.equal(t(['frontend/src/components/X.tsx', 'desktop/src/main.ts']).package, true);
});
test('desktop and licence changes also run the shell tests', () => {
  assert.equal(t(['desktop/src/main.ts']).shell, true);
  assert.equal(t(['licenses/policy.json']).shell, true);
  assert.equal(t(['frontend/src/components/X.tsx']).shell, false);
});
test('the force switch makes any change a packaging change', () => {
  assert.deepEqual(t(['docs/a.md'], { force: true }), { shell: false, app: true, package: true, staged: false });
});
test('no changed files is an error, never ordinary', () => {
  assert.throws(() => t([]));
});

test('desktop-mode code outside the desktop folders and the journeys fixtures are packaging', () => {
  for (const f of ['frontend/src/services/api.ts', 'frontend/src/app/layout.tsx', 'backend/src/main/kotlin/com/chessprobe/config/ConflictSafeDatabases.kt', 'frontend/journeys/fixtures/mockApi.ts', '.github/actions/x/action.yml'])
    assert.equal(t([f]).package, true, f);
});
test('a mixed change is as strict as its strictest file', () => {
  assert.deepEqual(t(['docs/a.md', 'frontend/src/components/X.tsx']), { shell: false, app: true, package: false, staged: true });
  assert.deepEqual(t(['docs/a.md', 'licenses/policy.json']), { shell: true, app: true, package: true, staged: false });
});
test('other root markdown and templates: only the named documentation is documentation', () => {
  assert.equal(t(['SECURITY.md']).package, true);
  assert.deepEqual(t(['.github/PULL_REQUEST_TEMPLATE.md']).app, false);
});

test('the command line reads the merge diff, counts both paths of a rename and honours the force switch', () => {
  const repo = mkdtempSync(join(tmpdir(), 'tiers-'));
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  const run = (env = {}) => execFileSync('node', [fileURLToPath(new URL('./ci-tiers.mjs', import.meta.url))], { cwd: repo, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '', ...env } });
  git('init', '-q'); mkdirSync(join(repo, 'desktop')); mkdirSync(join(repo, 'docs'));
  writeFileSync(join(repo, 'desktop/a.txt'), 'x\n'.repeat(20)); writeFileSync(join(repo, 'docs/b.md'), 'y\n');
  git('add', '.'); git('commit', '-qm', 'base');
  renameSync(join(repo, 'desktop/a.txt'), join(repo, 'docs/a.txt'));
  git('add', '-A'); git('commit', '-qm', 'move out of desktop');
  // HEAD^1 is the first parent, as on a pull request's merge commit; a plain commit has the same shape.
  assert.match(run(), /package=true/);
  git('commit', '-q', '--allow-empty', '-m', 'empty');
  assert.throws(() => run(), /No changed files/);
  writeFileSync(join(repo, 'docs/c.md'), 'z\n'); git('add', '.'); git('commit', '-qm', 'docs');
  assert.match(run(), /package=false/);
  assert.match(run({ FORCE_PACKAGE: 'true' }), /package=true/);
});
