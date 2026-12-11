// Dependency watch for the desktop application, run by desktop.yml on pull requests, pushes and releases.
// GitHub's alerts, Dependabot and scheduled scans read the default branch, which has no desktop/ files, so this
// is the only thing that watches Electron and the desktop npm tree.
//   fails: a high or critical advisory in a production dependency, any advisory against the pinned Electron,
//          and an Electron major outside the three newest (the majors the Electron project supports).
//   reports only: advisories in build tooling.
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SUPPORTED_MAJORS = 3;
const BLOCKING = new Set(['high', 'critical']);

function describe(vulnerability) {
  const advisories = vulnerability.via.filter((via) => typeof via === 'object').map((via) => `${via.title} (${via.url})`);
  return `${vulnerability.name} [${vulnerability.severity}]${advisories.length ? `: ${advisories.join('; ')}` : ''}`;
}

/** `all` and `production` are `npm audit --json` and `npm audit --omit=dev --json` results. */
export function evaluate({ all, production, electronVersion, latestElectronMajor }) {
  const failures = [];
  const buildTooling = [];
  for (const vulnerability of Object.values(production.vulnerabilities)) {
    if (BLOCKING.has(vulnerability.severity)) failures.push(`production dependency ${describe(vulnerability)}`);
  }
  for (const vulnerability of Object.values(all.vulnerabilities)) {
    if (vulnerability.name === 'electron') failures.push(`pinned Electron ${electronVersion}: ${describe(vulnerability)}`);
    else if (!BLOCKING.has(vulnerability.severity) || !(vulnerability.name in production.vulnerabilities)) buildTooling.push(describe(vulnerability));
  }
  // An exact pin is what the audit and the support check reason about; a range would let both pass unseen.
  if (!/^\d+\.\d+\.\d+$/.test(electronVersion)) failures.push(`Electron must be pinned to an exact version, found "${electronVersion}"`);
  const major = Number.parseInt(electronVersion, 10);
  if (major <= latestElectronMajor - SUPPORTED_MAJORS) {
    failures.push(`Electron ${major} is end of life: only the newest ${SUPPORTED_MAJORS} majors are supported and the latest is ${latestElectronMajor}`);
  }
  return { failures, buildTooling };
}

function audit(root, args) {
  // `npm audit` exits non-zero when it finds anything, so the exit status says nothing about whether it ran.
  const result = spawnSync('npm', ['audit', '--json', ...args], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' });
  const parsed = JSON.parse(result.stdout);
  if (!parsed.vulnerabilities) throw new Error(`npm audit failed: ${result.stdout}${result.stderr}`);
  return parsed;
}

async function latestMajor() {
  const response = await fetch('https://registry.npmjs.org/electron/latest');
  if (!response.ok) throw new Error(`npm registry answered ${response.status}`);
  return Number.parseInt((await response.json()).version, 10);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '..');
  const electronVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).devDependencies.electron;
  const { failures, buildTooling } = evaluate({
    all: audit(root, []),
    production: audit(root, ['--omit=dev']),
    electronVersion,
    latestElectronMajor: await latestMajor(),
  });
  const lines = [
    `### Desktop dependencies: ${failures.length ? 'failed' : 'ok'}`,
    ...failures.map((failure) => `- **${failure}**`),
    ...(buildTooling.length ? ['', `Other advisories (build tooling or below high severity; reported, not blocking): ${buildTooling.length}`, ...buildTooling.map((line) => `- ${line}`)] : []),
  ];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  process.exit(failures.length ? 1 : 0);
}
