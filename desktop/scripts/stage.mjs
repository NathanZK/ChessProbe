// Assembles build/stage/ (backend jar, UI, engine, licences) for packaging. The Java runtime is built
// separately by build-runtime.mjs because it only changes with the JDK.
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchEngine } from './fetch-engine.mjs';
import { generateNotices, stockfishNotice } from './notices.mjs';

const root = join(import.meta.dirname, '..');
const stage = join(root, 'build', 'stage');

function fail(message) {
  console.error(`stage: ${message}`);
  process.exit(1);
}

function emptyDir(name) {
  const dir = join(stage, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const libs = join(root, '..', 'backend', 'build', 'libs');
const jars = existsSync(libs) ? readdirSync(libs).filter((file) => file.endsWith('.jar') && !file.endsWith('-plain.jar')) : [];
if (jars.length === 1 && jars[0] !== `chessprobe-${version}.jar`) {
  fail(`${jars[0]} does not carry the desktop version ${version}. Run "npm run backend" so the jar is built with it.`);
}
if (jars.length !== 1) fail(`expected exactly one backend jar in backend/build/libs, found ${jars.length}. Run "npm run backend".`);
const ui = join(root, '..', 'frontend', 'out');
if (!existsSync(join(ui, 'index.html'))) fail('frontend/out/index.html not found. Build the frontend desktop export first.');

// Checked before anything is staged: the notices are generated from the interface's installed npm packages.
const frontend = join(root, '..', 'frontend');
if (!existsSync(join(frontend, 'node_modules'))) fail('frontend/node_modules not found. Run "npm ci" in frontend/ first; the third-party notices are generated from the installed packages.');
// ChessProbe's own licence (MIT) must travel with every copy of the application.
const projectLicense = join(root, '..', 'LICENSE');
if (!existsSync(projectLicense)) fail('LICENSE not found at the repository root; the package must carry the project licence.');

const stagedJar = join(emptyDir('backend'), 'chessprobe-backend.jar');
copyFileSync(join(libs, jars[0]), stagedJar);
cpSync(ui, emptyDir('ui'), { recursive: true });

let engine;
try {
  engine = await fetchEngine(emptyDir('engine'));
} catch (error) {
  fail(error.message);
}

const licenses = emptyDir('licenses');
const policy = JSON.parse(readFileSync(join(root, 'licenses', 'policy.json'), 'utf8'));
const generated = generateNotices({ backendJar: stagedJar, frontendDir: frontend, uiDir: join(stage, 'ui'), policy, textsDir: join(root, 'licenses', 'texts') });
if (generated.problems.length > 0) fail(`the third-party notices cannot be generated:\n  - ${generated.problems.join('\n  - ')}`);
const lock = JSON.parse(readFileSync(join(root, 'engine.lock.json'), 'utf8'));
const custom = readFileSync(join(stage, 'engine', 'build-id.txt'), 'utf8').startsWith('custom-');
const head = readFileSync(join(root, 'licenses', 'THIRD-PARTY-NOTICES.md'), 'utf8')
  .replace('{{STOCKFISH_BUILD}}', engine)
  .replace('{{STOCKFISH_DETAILS}}', stockfishNotice({ policy, lock, custom }));
const notices = `${head}\n${generated.text}\n`;
writeFileSync(join(licenses, 'THIRD-PARTY-NOTICES.md'), notices);
copyFileSync(join(root, 'licenses', 'Copying.txt'), join(licenses, 'Copying.txt'));
copyFileSync(projectLicense, join(licenses, 'ChessProbe-LICENSE.txt'));

console.log(`stage: staged ${jars[0]}, the UI, the engine and licences into ${stage}`);
if (!existsSync(join(stage, 'runtime', 'bin'))) console.log('stage: no Java runtime staged yet; run "npm run runtime".');
