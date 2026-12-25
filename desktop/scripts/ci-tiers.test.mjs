import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { classify } from './ci-tiers.mjs';

test('documentation and ordinary code: no staged package', () => {
  for (const f of ['docs/guide.md', 'README.md', 'website/index.html', '.github/PULL_REQUEST_TEMPLATE.md', '.github/workflows/ci.yml', 'scripts/verify.sh', 'frontend/src/components/X.tsx', 'frontend/journeys/happy/walks.ts', 'backend/src/main/kotlin/com/chessprobe/service/X.kt', 'backend/src/test/kotlin/X.kt'])
    assert.deepEqual(classify([f]), { shell: false, staged: false }, f);
});
test('dependencies, build settings, packaged resources and unknown paths: the staged package', () => {
  for (const f of ['backend/build.gradle.kts', 'backend/gradle/wrapper/gradle-wrapper.properties', 'backend/src/main/resources/application.yml', 'backend/src/main/java/X.java', 'frontend/package.json', 'frontend/package-lock.json', 'frontend/next.config.ts', 'frontend/public/x.svg', '.github/actions/x/action.yml', 'API_CONTRACT.md', 'SECURITY.md', 'Makefile', 'newtool/x.sh'])
    assert.deepEqual(classify([f]), { shell: false, staged: true }, f);
});
test('desktop and licence changes also run the shell tests', () => {
  for (const f of ['desktop/src/main.ts', 'licenses/policy.json', 'LICENSE', '.github/workflows/desktop.yml', '.github/workflows/desktop-release.yml'])
    assert.deepEqual(classify([f]), { shell: true, staged: true }, f);
});
test('a mixed change is as strict as its strictest file', () => {
  assert.deepEqual(classify(['docs/a.md', 'frontend/src/components/X.tsx']), { shell: false, staged: false });
  assert.deepEqual(classify(['frontend/src/components/X.tsx', 'backend/build.gradle.kts']), { shell: false, staged: true });
});
test('no changed files is an error, never ordinary', () => {
  assert.throws(() => classify([]));
});

test('the command line reads the merge diff, and counts both paths of a rename', () => {
  const repo = mkdtempSync(join(tmpdir(), 'tiers-'));
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  const run = () => execFileSync('node', [fileURLToPath(new URL('./ci-tiers.mjs', import.meta.url))], { cwd: repo, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '' } });
  git('init', '-q'); mkdirSync(join(repo, 'desktop')); mkdirSync(join(repo, 'docs'));
  writeFileSync(join(repo, 'desktop/a.txt'), 'x\n'.repeat(20)); writeFileSync(join(repo, 'docs/b.md'), 'y\n');
  git('add', '.'); git('commit', '-qm', 'base');
  renameSync(join(repo, 'desktop/a.txt'), join(repo, 'docs/a.txt'));
  git('add', '-A'); git('commit', '-qm', 'move out of desktop');
  // HEAD^1 is the first parent, as on a pull request's merge commit; a plain commit has the same shape.
  assert.match(run(), /staged=true/);
  git('commit', '-q', '--allow-empty', '-m', 'empty');
  assert.throws(() => run(), /No changed files/);
  writeFileSync(join(repo, 'docs/c.md'), 'z\n'); git('add', '.'); git('commit', '-qm', 'docs');
  assert.match(run(), /staged=false/);
});
