// Decides which Desktop validation a pull request needs, from the files it changes (docs/architecture/desktop.md,
// "Validation tiers"). Plain path lists, no file contents: an unknown path gets the staged package.
//   shell   desktop/ unit tests and lint
//   staged  the package is built and staged and its notices checked (Linux): every change that SKIP does not name
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Changes that cannot alter which libraries, assets or notices the package holds: documentation, and code that ci.yml covers
// (it also builds the desktop interface and checks its fonts and assets). Everything else runs, so a forgotten path is safe.
const SKIP = [
  /^docs\//, /^website\//, /^(README|AGENTS|CLAUDE)\.md$/, /^\.github\/(?!workflows\/desktop|actions\/)/, /^scripts\//,
  /^frontend\/(src|journeys)\//, /^backend\/src\/(main\/kotlin|test)\//,
];

export function classify(files) {
  if (files.length === 0) throw new Error('No changed files: refusing to guess a tier.');
  const staged = files.some((f) => !SKIP.some((r) => r.test(f)));
  const shell = files.some((f) => /^(desktop|licenses)\//.test(f) || f === 'LICENSE' || /^\.github\/workflows\/desktop[^/]*\.ya?ml$/.test(f));
  return { shell, staged };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = execFileSync('git', ['diff', '--name-only', '--no-renames', 'HEAD^1', 'HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const tiers = classify(files);
  const lines = Object.entries(tiers).map(([k, v]) => `${k}=${v}`);
  console.log(`${files.length} changed files\n${lines.join('\n')}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Desktop tiers: ${lines.join(', ')}\n`);
}
