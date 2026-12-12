// Decides which Desktop validation a pull request needs, from the files it changes (docs/architecture/desktop.md,
// "Validation tiers"). Plain path lists, no file contents: an unknown path needs the full packaged build.
//   shell   desktop/ unit tests and lint
//   app     the staged package is built and its notices checked (Linux): every change but documentation
//   package the packaged app is built, smoke-tested and driven by the journeys (macOS): see PACKAGING below
//   staged  app without package: the Linux staged-package job runs instead of the macOS one
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// PACKAGING: whatever ends up in the app, or is exercised by its journeys. Checked first, so it wins over ORDINARY.
const PACKAGING = [
  /^desktop\//, /^licenses\//, /^LICENSE$/, /^API_CONTRACT\.md$/,
  /^\.github\/workflows\/desktop[^/]*\.ya?ml$/, /^\.github\/actions\//,
  /^frontend\/src\/desktop\//, /^frontend\/src\/(services\/api\.ts|app\/layout\.tsx|hooks\/(useAccountSession|useAuthPage)\.ts|components\/(AccountMenu|HeaderAccountStatus)\.tsx)$/, /^frontend\/(journeys\/(desktop|support|happy|fixtures)\/|playwright\.desktop\.config\.ts$|next\.config\.|package(-lock)?\.json$|public\/)/,
  /^backend\/src\/main\/kotlin\/com\/chessprobe\/(desktop|config)\//, /^backend\/src\/main\/kotlin\/com\/chessprobe\/service\/EngineAnalysisService\.kt$/, /^backend\/src\/main\/resources\//,
  /^backend\/(build\.gradle\.kts|settings\.gradle\.kts|gradle\/|gradlew)/,
];
// ORDINARY: code and files whose effect on the packaged app the other checks (ci.yml, sqliteTest, the desktop export) cover.
const ORDINARY = [
  /^docs\//, /^website\//, /^README\.md$/, /^(AGENTS|CLAUDE)\.md$/, /^\.github\/(?!workflows\/desktop)/,
  /^frontend\/src\//, /^backend\/src\/(main\/kotlin|test)\//, /^frontend\/journeys\/(?!desktop\/|support\/|happy\/|fixtures\/)/,
  /^scripts\//,
];
const DOCS = [/^docs\//, /^website\//, /^(README|AGENTS|CLAUDE)\.md$/, /^\.github\/(ISSUE_TEMPLATE\/|PULL_REQUEST_TEMPLATE\.md$)/];

const any = (list, f) => list.some((r) => r.test(f));

export function classify(files, { force = false } = {}) {
  if (files.length === 0) throw new Error('No changed files: refusing to guess a tier.');
  const pack = force || files.some((f) => any(PACKAGING, f) || !any(ORDINARY, f));
  const app = pack || files.some((f) => !any(DOCS, f));
  const shell = files.some((f) => /^(desktop|licenses)\//.test(f) || f === 'LICENSE' || /^\.github\/workflows\/desktop[^/]*\.ya?ml$/.test(f));
  return { shell, app, package: pack, staged: app && !pack };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = execFileSync('git', ['diff', '--name-only', '--no-renames', 'HEAD^1', 'HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const tiers = classify(files, { force: process.env.FORCE_PACKAGE === 'true' });
  const lines = Object.entries(tiers).map(([k, v]) => `${k}=${v}`);
  console.log(`${files.length} changed files\n${lines.join('\n')}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Desktop tiers: ${lines.join(', ')}\n`);
}
