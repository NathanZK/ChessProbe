import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { generateNotices, splitJarName, stockfishNotice, underLgpl } from '../../licenses/lib/notices.mjs';
import { NON_AFFILIATION } from '../../licenses/lib/statements.mjs';

// The licence inventory and the generator are shared with the web and Docker distributions (licenses/ at the repository
// root; its own tests are licenses/test/). What is tested here is what the desktop application adds: its hand-written
// notices head, the engine details from engine.lock.json, the Electron runtime components, Help > Licences and the real
// staged package.
const root = join(import.meta.dirname, '..');
const repo = join(root, '..');
const textsDir = join(repo, 'licenses', 'texts');
const policyFile = JSON.parse(readFileSync(join(repo, 'licenses', 'policy.json'), 'utf8'));
const read = (file) => readFileSync(join(root, file), 'utf8');

test('the desktop notices head states the licence and the non-affiliation in the same words as every other surface', () => {
  const head = read('licenses/THIRD-PARTY-NOTICES.md');
  assert.ok(head.includes(NON_AFFILIATION), `the head must say: ${NON_AFFILIATION}`);
  assert.match(head, /ChessProbe-LICENSE\.txt/);
});

test('the Electron runtime components of the policy are those of the Electron version the desktop package pins', () => {
  const pinned = JSON.parse(read('package.json')).devDependencies.electron;
  const components = policyFile.runtimeComponents.filter((c) => c.profiles.includes('desktop'));
  assert.deepEqual(components.map((c) => c.name.split(' ')[0]).sort(), ['Mantle', 'ReactiveObjC', 'libffmpeg']);
  for (const c of components) assert.equal(c.electron, pinned, `${c.name} was reviewed for Electron ${c.electron}, but the package pins ${pinned}: review its sources again`);
});

test('the hand-written notices name every LGPL library of the policy at the version it ships', () => {
  const template = readFileSync(join(root, 'licenses', 'THIRD-PARTY-NOTICES.md'), 'utf8');
  const lgpl = Object.entries(policyFile.jars).filter(([, e]) => underLgpl(e));
  assert.equal(lgpl.length, 3);
  for (const [file] of lgpl) {
    const { artifact, version } = splitJarName(file);
    assert.ok(template.includes(`\`${artifact}\` ${version}`), `${file} is not named in THIRD-PARTY-NOTICES.md`);
  }
});

test('the hand-written notices give the source address of the version of each LGPL library', () => {
  const template = read('licenses/THIRD-PARTY-NOTICES.md');
  for (const a of policyFile.sourceArchives) assert.ok(template.includes(`<https://github.com/${a.repository}/tree/${a.tag}>`), `${a.name} ${a.tag}`);
  const { artifact, version } = splitJarName(Object.keys(policyFile.jars).find((f) => f.startsWith('hibernate-core-')));
  assert.ok(template.includes(`<https://repo1.maven.org/maven2/org/hibernate/orm/${artifact}/${version}/>`), `${artifact} ${version}`);
});

test('the copyright line the application shows names the LGPL library and where its licence is', async () => {
  const { copyright } = JSON.parse(read('package.json')).build;
  assert.match(copyright, /^Copyright © 2026 ChessProbe contributors\. /);
  assert.match(copyright, /Hibernate ORM \(LGPL-2\.1-or-later\)/);
  assert.ok(copyright.includes('Help > Licences and Notices'));
  assert.match(read('src/menu.ts'), /label: 'Licences and Notices'/);
});

test('the package takes nothing beyond the reviewed files: a runtime dependency or a new resource needs a licence review', () => {
  const { dependencies, build } = JSON.parse(read('package.json'));
  assert.equal(dependencies, undefined, 'a runtime dependency is shipped in the package and the licence inventory does not cover it');
  assert.deepEqual(build.files, ['dist/src/**/*', 'package.json']);
  assert.deepEqual(build.extraResources.map((r) => `${r.from} > ${r.to}`), ['backend', 'runtime', 'ui', 'engine', 'licenses'].map((d) => `build/stage/${d} > ${d}`));
  assert.deepEqual(build.linux.extraResources, [{ from: 'resources/icon.png', to: 'icon.png' }]);
  for (const platform of ['mac', 'win']) assert.equal(build[platform].extraResources ?? build[platform].extraFiles ?? build[platform].files, undefined, platform);
  assert.equal(build.extraFiles, undefined);
});

test('the Stockfish details follow engine.lock.json, and say so plainly for a custom engine', () => {
  const lock = JSON.parse(readFileSync(join(root, 'engine.lock.json'), 'utf8'));
  assert.equal(policyFile.stockfish.tag, lock.tag, 'licenses/policy.json describes another Stockfish tag than engine.lock.json');
  const official = stockfishNotice({ policy: policyFile, lock, custom: false });
  assert.match(official, new RegExp(`commit \\\`${policyFile.stockfish.commit}\\\``));
  assert.match(official, new RegExp(policyFile.stockfish.network.sha256));
  for (const asset of Object.values(lock.assets)) assert.ok(official.includes(asset.sha256), asset.name);
  assert.match(official, /does not modify Stockfish/);
  const custom = stockfishNotice({ policy: policyFile, lock, custom: true });
  assert.match(custom, /supplied by whoever built it/);
  assert.equal(custom.includes('official release asset'), false);
  assert.throws(() => stockfishNotice({ policy: { stockfish: { ...policyFile.stockfish, tag: 'sf_20' } }, lock, custom: false }), /pins sf_19/);
});

// Runs on a real staged package (after `npm run backend` and `npm run stage`); skipped when there is none.
const staged = join(root, 'build', 'stage', 'backend', 'chessprobe-backend.jar');
const frontendDir = join(root, '..', 'frontend');
const uiDir = join(root, 'build', 'stage', 'ui');
const realSkip = !existsSync(staged) || !existsSync(join(frontendDir, 'node_modules')) || !existsSync(uiDir) ? 'no staged package or frontend/node_modules' : false;
test('the generated notices for the real staged package are complete and keep third-party licences intact', { skip: realSkip && !process.env.CHESSPROBE_REQUIRE_STAGED }, () => {
  assert.equal(realSkip, false, 'CHESSPROBE_REQUIRE_STAGED is set (the packaged-app CI jobs), so the real staged package must exist: npm run stage runs first');
  const { text, problems, shipped, texts } = generateNotices({ backendJar: staged, frontendDir, uiDir, policy: policyFile, textsDir, profile: 'desktop' });
  assert.deepEqual(problems, []);
  assert.equal(shipped.length, Object.keys(policyFile.jars).length);
  for (const file of shipped) {
    const { artifact, version } = splitJarName(file);
    assert.ok(text.includes(`### ${artifact} ${version}`), `${file} missing`);
  }
  // Every referenced licence text exists in the appendix.
  for (const ref of new Set(text.match(/\bT\d+\b/g))) assert.ok(texts.some((t) => t.id === ref), `${ref} referenced but not in the appendix`);
  // The three Hibernate libraries are LGPL and the LGPL text is present.
  assert.match(text, /### hibernate-core 6\.5\.3\.Final[\s\S]*?Licence: LGPL-2\.1-or-later/);
  assert.match(text, /GNU LESSER GENERAL PUBLIC LICENSE\n\s+Version 2\.1/);
  // Third-party sections never carry the project's own copyright line.
  assert.equal(text.includes('Copyright (c) 2026 ChessProbe contributors'), false, 'the MIT notice of the project must not replace or appear inside third-party notices');
  // What ships in the interface and at the root of the archive is covered.
  for (const wanted of ['### tailwindcss 4.3.3', '### process (browser polyfill vendored inside Next.js)', '### path-to-regexp (vendored inside Next.js)', '### React and React DOM (canary build vendored inside Next.js)', '### core-js (polyfills vendored inside Next.js)', '### Spring Boot loader', '### Plus Jakarta Sans', '### JetBrains Mono', '### Material Symbols Outlined']) {
    assert.ok(text.includes(wanted), wanted);
  }
  assert.match(text, /Copyright \(c\) 2014-2024 Denis Pushkarev/);
  assert.match(text, /NOTICE \(META-INF\/NOTICE\.md\)/);
  assert.match(text, /This product includes the following softwares developed by David Crawshaw/);
  assert.match(text, /Embedded code: fastutil/);
  // The licences of the packages bundled inside the Swagger UI files are carried.
  assert.match(text, /### swagger-ui 5\.31\.0[\s\S]*?- Bundled code: T\d+/);
  assert.match(text, /Copyright \(c\) 2017 sudodoki/);
  // The owner's elections are recorded with their evidence.
  assert.match(text, /### logback-classic[\s\S]*?the project takes EPL-2\.0/);
  assert.match(text, /### jakarta\.persistence-api[\s\S]*?the project takes BSD-3-Clause/);
  assert.equal(text.includes('not yet chosen among these options'), false);
  // The artwork, the generated sounds and the Electron runtime components are listed.
  assert.match(text, /## Artwork[\s\S]*Cburnett[\s\S]*Material Symbols "chess" glyph/);
  assert.match(text, /## Generated media[\s\S]*generate-sounds\.mjs/);
  assert.match(text, /## Runtime components[\s\S]*### Mantle[\s\S]*### ReactiveObjC[\s\S]*### libffmpeg/);
  // The font checks bite on the real fonts.
  const mutated = structuredClone(policyFile);
  mutated.fonts[0].versionPrefix = 'Version 0.1';
  assert.match(generateNotices({ backendJar: staged, frontendDir, uiDir, policy: mutated, textsDir, profile: 'desktop' }).problems.join('\n'), /is Version .* but the policy reviewed Version 0\.1/);
  const noFont = structuredClone(policyFile);
  noFont.fonts = noFont.fonts.filter((f) => f.family !== 'JetBrains Mono');
  assert.match(generateNotices({ backendJar: staged, frontendDir, uiDir, policy: noFont, textsDir, profile: 'desktop' }).problems.join('\n'), /font family "JetBrains Mono" is not in licenses\/policy\.json/);
  const noEmbeds = structuredClone(policyFile);
  delete noEmbeds.jars['networkanalysis-1.3.0.jar'].embeds;
  assert.match(generateNotices({ backendJar: staged, frontendDir, uiDir, policy: noEmbeds, textsDir, profile: 'desktop' }).problems.join('\n'), /acknowledgedOverlaps fastutil-core-8\.5\.12\.jar \+ networkanalysis-1\.3\.0\.jar needs an embeds record/);
  const wrongLicence = structuredClone(policyFile);
  wrongLicence.jars['checker-qual-3.55.1.jar'].spdx = 'Apache-2.0';
  assert.match(generateNotices({ backendJar: staged, frontendDir, uiDir, policy: wrongLicence, textsDir, profile: 'desktop' }).problems.join('\n'), /checker-qual-3\.55\.1\.jar: the jar's own metadata names MIT but the policy says Apache-2\.0/);
  const copyright = structuredClone(policyFile);
  copyright.fonts[0].copyrightInFont = 'Copyright 1999 Someone Else';
  assert.match(generateNotices({ backendJar: staged, frontendDir, uiDir, policy: copyright, textsDir, profile: 'desktop' }).problems.join('\n'), /carries the copyright .* but the policy reviewed "Copyright 1999 Someone Else"/);
  const phantom = structuredClone(policyFile);
  phantom.fonts.push({ ...phantom.fonts[0], family: 'Phantom Sans', name: 'Phantom Sans', copyrightInFont: 'x', versionPrefix: 'x' });
  assert.match(generateNotices({ backendJar: staged, frontendDir, uiDir, policy: phantom, textsDir, profile: 'desktop' }).problems.join('\n'), /font Phantom Sans is in licenses\/policy\.json but no shipped font file carries that family/);
  // Deterministic: the same inputs give the same file.
  assert.equal(generateNotices({ backendJar: staged, frontendDir, uiDir, policy: policyFile, textsDir, profile: 'desktop' }).text, text);
});

test('the files the Help menu requires are exactly the ones staging writes into licenses/', async () => {
  const { REQUIRED_NOTICES } = await import('../dist/src/menu.js');
  const stage = readFileSync(join(root, 'scripts', 'stage.mjs'), 'utf8');
  for (const file of REQUIRED_NOTICES) assert.ok(stage.includes(`'${file}'`), `${file} is required by Help > Licences but not written by stage.mjs`);
  const builder = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).build;
  assert.ok(builder.extraResources.some((r) => r.from === 'build/stage/licenses' && r.to === 'licenses'), 'the licenses folder is not copied to Resources/licenses');
});

test('the Windows installer and the macOS disk image show ChessProbe\'s licence from the file staging writes into the package', () => {
  const build = JSON.parse(read('package.json')).build;
  assert.equal(build.nsis.license, 'build/stage/licenses/ChessProbe-LICENSE.txt');
  assert.equal(build.dmg.license, 'build/stage/licenses/ChessProbe-LICENSE.txt');
  assert.ok(read('scripts/stage.mjs').includes("'ChessProbe-LICENSE.txt'"), 'staging must write the file the installer shows');
});
