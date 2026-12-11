// Builds the backend jar with this package's version, so the installer, the app and the backend report one version.
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
// An older jar left in libs/ would make staging ambiguous.
rmSync(join(root, '..', 'backend', 'build', 'libs'), { recursive: true, force: true });
const windows = process.platform === 'win32';
const result = spawnSync(windows ? 'gradlew.bat' : './gradlew', ['bootJar', `-PdesktopVersion=${version}`], {
  cwd: join(root, '..', 'backend'),
  stdio: 'inherit',
  shell: windows,
});
process.exit(result.status ?? 1);
