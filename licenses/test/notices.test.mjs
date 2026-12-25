import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { checkBundled, chunkResources, packageOf } from '../lib/bundled-packages.cjs';
import { checkExport, checkNpmInventory, productionClosure } from '../lib/npm-inventory.mjs';
import { generateNotices, licenceProblem, metadataLicences, splitJarName, stockfishNotice, underLgpl } from '../lib/notices.mjs';
import { readWoff2Names } from '../lib/woff2.mjs';
import { readZip } from '../lib/zip.mjs';

const root = join(import.meta.dirname, '..', '..');
const textsDir = join(root, 'licenses', 'texts');
const policyFile = JSON.parse(readFileSync(join(root, 'licenses', 'policy.json'), 'utf8'));
const realLock = JSON.parse(readFileSync(join(root, 'frontend', 'package-lock.json'), 'utf8')).packages;

/** A ZIP built by hand: stored entries (as Spring Boot stores nested jars) or deflated ones; `tamper` can corrupt a field. */
function zip(files, { deflated = new Set(), crcs = {}, names = {} } = {}) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const plain = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const method = deflated.has(name) ? 8 : 0;
    const data = method === 8 ? deflateRawSync(plain) : plain;
    const nameBytes = Buffer.from(names[name] ?? name);
    const crc = crcs[name] ?? crc32(plain);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(method, 10);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(data.length, 20);
    head.writeUInt32LE(plain.length, 24);
    head.writeUInt16LE(nameBytes.length, 28);
    head.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([head, nameBytes]));
    parts.push(local, nameBytes, data);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

/**
 * A staged backend jar, a frontend with a lockfile and installed packages, and a policy. `lock` and `ui` override the defaults.
 * By default every listed package is a production dependency of the root and is installed with `licence`.
 */
function fixture({ jars, npm = {}, policy, lock, manifest }) {
  const dir = mkdtempSync(join(tmpdir(), 'notices-'));
  const outer = { 'META-INF/MANIFEST.MF': manifest ?? 'Manifest-Version: 1.0\nSpring-Boot-Version: 9.9.9\n' };
  for (const [file, entries] of Object.entries(jars)) outer[`BOOT-INF/lib/${file}`] = zip(entries);
  const backendJar = join(dir, 'backend.jar');
  writeFileSync(backendJar, zip(outer));
  const frontendDir = join(dir, 'frontend');
  mkdirSync(frontendDir, { recursive: true });
  const packages = { '': { dependencies: {}, devDependencies: {} } };
  for (const [name, pkg] of Object.entries(npm)) {
    const d = join(frontendDir, 'node_modules', name);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'package.json'), JSON.stringify({ name, version: pkg.version }));
    if (pkg.licence) writeFileSync(join(d, 'LICENSE'), pkg.licence);
    for (const c of pkg.compiled ?? []) mkdirSync(join(d, 'dist', 'compiled', c), { recursive: true });
    packages[`node_modules/${name}`] = { version: pkg.version, license: pkg.lockLicense ?? 'MIT' };
    packages[''][pkg.dev ? 'devDependencies' : 'dependencies'][name] = pkg.version;
  }
  writeFileSync(join(frontendDir, 'package-lock.json'), JSON.stringify({ packages: lock ?? packages }));
  // A current notice review unless the test says otherwise (`notice` given, even as undefined).
  for (const [file, e] of Object.entries(policy.jars ?? {})) if (!('notice' in e)) e.notice = { reviewed: splitJarName(file).version, result: 'none' };
  const full = { jars: {}, npm: {}, npmExcluded: [], embedded: [], fonts: [], pending: [], assets: [], components: [], acknowledgedOverlaps: [], acknowledgedGaps: [], ...policy };
  return { backendJar, frontendDir, dir, policy: full, textsDir };
}
const entry = (extra = {}) => ({ group: 'org.test', spdx: 'MIT', evidence: 'artifact', ...extra });

test('jar file names split into artifact and version', () => {
  assert.deepEqual(splitJarName('hibernate-core-6.5.3.Final.jar'), { artifact: 'hibernate-core', version: '6.5.3.Final' });
  assert.deepEqual(splitJarName('jakarta.annotation-api-2.1.1.jar'), { artifact: 'jakarta.annotation-api', version: '2.1.1' });
  assert.deepEqual(splitJarName('log4j-to-slf4j-2.25.5.jar'), { artifact: 'log4j-to-slf4j', version: '2.25.5' });
  assert.throws(() => splitJarName('noversion.jar'));
});

// ---- the NOTICE review ---------------------------------------------------------------------------------------------
test('adversarial: a library moved to a new version with the old review and texts left in place fails', () => {
  const old = entry({ notice: { reviewed: '1.0', result: 'carried' }, notices: [{ file: 'NOTICE-kotlin-2.1.0.txt', label: 'l' }] });
  const f = fixture({ jars: { 'alpha-1.1.jar': { LICENSE: 'A' } }, policy: { jars: { 'alpha-1.1.jar': old } } });
  assert.match(generateNotices(f).problems.join('\n'), /alpha-1\.1\.jar: the NOTICE was reviewed for 1\.0 but 1\.1 ships: look for a NOTICE at the new release tag and re-read the entry's notices, textFile and embeds/);
});

test('adversarial: a missing, unknown or unsupported notice result fails', () => {
  const problem = (notice, files = {}) => generateNotices(fixture({ jars: { 'a-1.0.jar': { LICENSE: 'A', ...files } }, policy: { jars: { 'a-1.0.jar': entry({ notice }) } } })).problems.join('\n');
  assert.match(problem(undefined), /no notice review/);
  assert.match(problem({ reviewed: '1.0', result: 'fine' }), /"fine" is not one of/);
  assert.match(problem({ reviewed: '1.0', result: 'carried' }), /has no notices/);
  assert.match(problem({ reviewed: '1.0', result: 'in jar' }), /the jar has no NOTICE file/);
  assert.match(problem({ reviewed: '1.0', result: 'not carried' }), /needs why/);
  assert.match(problem({ reviewed: '1.0', result: 'not found' }), /needs why/);
  assert.equal(problem({ reviewed: '1.0', result: 'in jar' }, { 'META-INF/NOTICE': 'n' }), '');
  const why = fixture({ jars: { 'a-1.0.jar': { LICENSE: 'A' } }, policy: { jars: { 'a-1.0.jar': entry({ notice: { reviewed: '1.0', result: 'not found', why: 'no tag' } }) } } });
  assert.match(generateNotices(why).text, /- NOTICE file not found: no tag/);
});

test('every library of the real policy records a notice review of its own version', () => {
  for (const [file, e] of Object.entries(policyFile.jars)) assert.equal(e.notice?.reviewed, splitJarName(file).version, file);
});

test('named copyright holders and evidence from source headers are printed', () => {
  const f = fixture({ jars: { 'beta-2.0.jar': {} }, policy: { jars: { 'beta-2.0.jar': entry({ spdx: 'Apache-2.0', evidence: 'sources', copyright: 'Copyright 2000 Someone' }) } } });
  const { text, problems } = generateNotices(f);
  assert.deepEqual(problems, []);
  assert.match(text, /- Read from: the headers of its published source files, which agree with the Maven metadata/);
  assert.match(text, /- Copyright: Copyright 2000 Someone \(from the headers of its source files\)/);
  assert.match(text, /the jar carries no licence file of its own/);
});

test('an LGPL licence counts when it is the only one or the elected one, never as an option not taken', () => {
  assert.ok(underLgpl({ spdx: 'LGPL-2.1-only' }) && underLgpl({ spdx: 'LGPL-2.1-or-later' }));
  assert.ok(underLgpl({ spdx: 'EPL-2.0 OR LGPL-2.1-only', election: 'LGPL-2.1-only' }));
  for (const e of [{ spdx: 'EPL-2.0 OR LGPL-2.1-only' }, { spdx: 'EPL-2.0 OR LGPL-2.1-only', election: 'EPL-2.0' }, { spdx: 'Apache-2.0' }]) assert.equal(underLgpl(e), false, JSON.stringify(e));
});

test('the website ships exactly the files the policy has reviewed', () => {
  const assets = join(root, 'website', 'assets');
  const files = readdirSync(assets, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => relative(assets, join(d.parentPath, d.name)).split('\\').join('/'));
  assert.deepEqual(files.sort(), Object.keys(policyFile.websiteAssets).sort(), 'website/assets changed: record where each new file comes from in websiteAssets of licenses/policy.json');
});

// ---- the ZIP reader ------------------------------------------------------------------------------------------------
test('the ZIP reader returns the content of stored and deflated entries, and refuses ZIP64', () => {
  const archive = readZip(zip({ 'a/stored.txt': 'hello stored', 'b/packed.txt': 'compressed text '.repeat(40) }, { deflated: new Set(['b/packed.txt']) }));
  assert.deepEqual(archive.names(), ['a/stored.txt', 'b/packed.txt']);
  assert.equal(archive.read('a/stored.txt').toString(), 'hello stored');
  assert.equal(archive.read('b/packed.txt').toString(), 'compressed text '.repeat(40));
  const big = zip({ 'x.txt': 'x' });
  big.writeUInt16LE(0xffff, big.length - 22 + 10);
  assert.throws(() => readZip(big), /ZIP64/);
});

test('the ZIP reader refuses unsafe entry names, duplicates, a wrong CRC and an unknown method', () => {
  for (const bad of ['../evil.txt', '/abs.txt', 'a/../../b.txt', 'a\\b.txt', 'C:/x.txt']) {
    assert.throws(() => readZip(zip({ placeholder: 'x' }, { names: { placeholder: bad } })), /unsafe archive entry name/, bad);
  }
  assert.throws(() => readZip(zip({ one: 'x', two: 'y' }, { names: { two: 'one' } })), /duplicate archive entry/);
  assert.throws(() => readZip(zip({ 'a.txt': 'abc' }, { crcs: { 'a.txt': 123 } })).read('a.txt'), /CRC-32/);
  const odd = zip({ 'a.txt': 'abc' });
  odd.writeUInt16LE(99, odd.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 10);
  assert.throws(() => readZip(odd).read('a.txt'), /unsupported ZIP compression method 99/);
  assert.throws(() => readZip(Buffer.from('not a zip')), /not a ZIP file/);
});

// ---- Java libraries -------------------------------------------------------------------------------------------------
test('a licence file inside a jar is reproduced as the jar ships it, and a NOTICE with it', () => {
  const f = fixture({ jars: { 'alpha-1.0.jar': { 'META-INF/LICENSE': 'ALPHA LICENCE TEXT\nCopyright Alpha Authors', 'META-INF/NOTICE': 'Alpha notice line', 'a/A.class': 'x' } }, policy: { jars: { 'alpha-1.0.jar': entry({ group: 'org.alpha', spdx: 'BSD-3-Clause' }) } } });
  const { text, problems } = generateNotices(f);
  assert.deepEqual(problems, []);
  assert.match(text, /### alpha 1\.0/);
  assert.match(text, /ALPHA LICENCE TEXT\n {4}Copyright Alpha Authors/);
  assert.match(text, /Alpha notice line/);
  assert.match(text, /https:\/\/repo1\.maven\.org\/maven2\/org\/alpha\/alpha\/1\.0\//);
});

test('adversarial: a new unlisted jar, a changed version and a stale policy entry all fail', () => {
  const unlisted = fixture({ jars: { 'known-1.0.jar': { LICENSE: 'K' }, 'brandnew-1.0.jar': { LICENSE: 'N' } }, policy: { jars: { 'known-1.0.jar': entry() } } });
  assert.match(generateNotices(unlisted).problems.join('\n'), /Java library brandnew-1\.0\.jar ships but is not in licenses\/policy\.json/);
  const bumped = fixture({ jars: { 'known-1.1.jar': { LICENSE: 'K' } }, policy: { jars: { 'known-1.0.jar': entry() } } });
  const text = generateNotices(bumped).problems.join('\n');
  assert.match(text, /known-1\.1\.jar ships but is not in licenses\/policy\.json/);
  assert.match(text, /lists known-1\.0\.jar, which no longer ships/);
});

test('adversarial: a library with no licence text at all fails unless it is acknowledged', () => {
  const f = fixture({ jars: { 'gamma-3.0.jar': { 'g/G.class': 'x' } }, policy: { jars: { 'gamma-3.0.jar': entry({ spdx: 'MIT', evidence: 'published POM' }) } } });
  const r = generateNotices(f);
  assert.deepEqual(r.gaps, ['gamma 3.0 (MIT)']);
  assert.match(r.problems.join('\n'), /gamma 3\.0 \(MIT\) has no licence text/);
  assert.match(r.text, /Licence text: NOT BUNDLED/);
  const ok = fixture({ jars: { 'gamma-3.0.jar': { 'g/G.class': 'x' } }, policy: { jars: { 'gamma-3.0.jar': entry() } }, });
  ok.policy.acknowledgedGaps = ['gamma 3.0 (MIT)'];
  assert.deepEqual(generateNotices(ok).problems, []);
});

test('a library with no licence text of its own gets the standard text of its licence, or an upstream text file', () => {
  const f = fixture({ jars: { 'beta-2.0.jar': { 'b/B.class': 'x' }, 'epsilon-1.0.jar': { 'e/E.class': 'x' } }, policy: { jars: { 'beta-2.0.jar': entry({ spdx: 'Apache-2.0', evidence: 'published POM' }), 'epsilon-1.0.jar': entry({ evidence: 'upstream', textFile: 'MIT-webjars-locator-lite-1.1.3.txt' }) } } });
  const { text, problems } = generateNotices(f);
  assert.deepEqual(problems, []);
  assert.match(text, /### beta 2\.0[\s\S]*standard text of the licence; the jar carries no copyright notice of its own/);
  assert.match(text, /Apache License\n {4}Version 2\.0, January 2004/);
  assert.match(text, /Copyright \(c\) 2013 James Ward/);
  const missing = fixture({ jars: { 'zeta-1.0.jar': {} }, policy: { jars: { 'zeta-1.0.jar': entry({ textFile: 'nope.txt' }) } } });
  assert.match(generateNotices(missing).problems.join(), /nope\.txt is missing/);
});

test('adversarial: an unknown, absent or unreviewed licence is never turned into a permissive one', () => {
  for (const spdx of [undefined, '', 'UNKNOWN', 'NOASSERTION', 'Proprietary', 'GPL-3.0-only', 'AGPL-3.0-or-later', 'MIT AND SSPL-1.0']) {
    const f = fixture({ jars: { 'x-1.jar': { LICENSE: 'T' } }, policy: { jars: { 'x-1.jar': { group: 'g', spdx, evidence: 'artifact' } } } });
    assert.match(generateNotices(f).problems.join('\n'), /x-1\.jar: (no licence is recorded|".+" is not a licence the project has reviewed)/, String(spdx));
  }
  assert.equal(licenceProblem('MIT'), undefined);
  assert.equal(licenceProblem('EPL-2.0 OR LGPL-2.1-only'), undefined);
  assert.equal(licenceProblem('EPL-2.0 OR GPL-2.0-only WITH Classpath-exception-2.0'), undefined);
  assert.equal(licenceProblem('EPL-2.0 AND BSD-3-Clause AND Apache-1.1'), undefined);
  assert.match(licenceProblem('GPL-2.0-only'), /not a licence the project has reviewed/);
});

test('adversarial: two versions of one library cannot both be described', () => {
  const f = fixture({ jars: { 'dup-1.0.jar': { LICENSE: 'A' }, 'dup-2.0.jar': { LICENSE: 'B' } }, policy: { jars: { 'dup-1.0.jar': entry(), 'dup-2.0.jar': entry() } } });
  assert.match(generateNotices(f).problems.join('\n'), /two versions of dup ship \(dup-1\.0\.jar, dup-2\.0\.jar\)/);
});

test('adversarial: embedded or shaded code (classes in two jars) must be acknowledged, and an acknowledgement must still be true', () => {
  const jars = { 'host-1.0.jar': { LICENSE: 'H', 'it/x/Shaded.class': 'a' }, 'lib-1.0.jar': { LICENSE: 'L', 'it/x/Shaded.class': 'a' } };
  const f = fixture({ jars, policy: { jars: { 'host-1.0.jar': entry(), 'lib-1.0.jar': entry() } } });
  assert.match(generateNotices(f).problems.join('\n'), /1 classes are defined in both host-1\.0\.jar \+ lib-1\.0\.jar: embedded or shaded code/);
  f.policy.jars['host-1.0.jar'].embeds = [{ prefix: 'it/x/', name: 'shaded-lib', spdx: 'MIT', note: 'compiled in' }];
  f.policy.acknowledgedOverlaps = [{ jars: ['lib-1.0.jar', 'host-1.0.jar'], reason: 'r' }];
  const ok = generateNotices(f);
  assert.deepEqual(ok.problems, []);
  assert.match(ok.text, /Embedded code: shaded-lib \(MIT\); compiled in/);
  f.policy.jars['host-1.0.jar'].embeds = [{ prefix: 'it/x/Other', name: 'unrelated', spdx: 'MIT', note: 'n' }];
  assert.match(generateNotices(f).problems.join('\n'), /needs an embeds record/, 'a record about other code does not cover the shared classes');
  f.policy.jars['host-1.0.jar'].embeds = [{ prefix: 'it/gone/', name: 'gone', spdx: 'MIT', note: 'n' }];
  assert.match(generateNotices(f).problems.join('\n'), /says it embeds gone \(it\/gone\/\) but no such classes/);
  const stale = fixture({ jars: { 'solo-1.0.jar': { LICENSE: 'S' } }, policy: { jars: { 'solo-1.0.jar': entry() }, acknowledgedOverlaps: [{ jars: ['a-1.jar', 'b-1.jar'], reason: 'r' }] } });
  assert.match(generateNotices(stale).problems.join('\n'), /acknowledgedOverlaps lists a-1\.jar \+ b-1\.jar, which no longer overlap/);
});

test('the Spring Boot loader at the root of the archive must be the version the policy reviewed', () => {
  const classes = { 'org/springframework/boot/loader/launch/JarLauncher.class': 'x' };
  const base = { jars: { 'k-1.jar': { LICENSE: 'K' } }, policy: { jars: { 'k-1.jar': entry() }, components: [{ name: 'Spring Boot loader', prefix: 'org/springframework/boot/loader/', manifestVersion: 'Spring-Boot-Version', version: '9.9.9', spdx: 'Apache-2.0', text: 'Apache-2.0', source: 'https://example.test', evidence: 'upstream', note: 'n' }] } };
  const outerWith = (manifest) => {
    const f = fixture({ ...base, manifest });
    const outer = readZip(readFileSync(f.backendJar));
    const entries = Object.fromEntries(outer.names().map((n) => [n, outer.read(n)]));
    writeFileSync(f.backendJar, zip({ ...entries, ...classes }));
    return f;
  };
  const ok = generateNotices(outerWith('Spring-Boot-Version: 9.9.9\n'));
  assert.deepEqual(ok.problems, []);
  assert.match(ok.text, /### Spring Boot loader 9\.9\.9/);
  assert.match(generateNotices(outerWith('Spring-Boot-Version: 9.9.10\n')).problems.join(), /is 9\.9\.10 in the backend archive but the policy reviewed 9\.9\.9/);
  assert.match(generateNotices(fixture(base)).problems.join(), /no classes under org\/springframework\/boot\/loader\//);
});

test('adversarial: code in the backend archive that is neither ChessProbe\'s own nor a listed component fails', () => {
  const f = fixture({ jars: { 'k-1.jar': { LICENSE: 'K' } }, policy: { jars: { 'k-1.jar': entry() }, originalClassRoots: ['com/mine/'] } });
  const outer = readZip(readFileSync(f.backendJar));
  const entries = Object.fromEntries(outer.names().map((n) => [n, outer.read(n)]));
  writeFileSync(f.backendJar, zip({ ...entries, 'BOOT-INF/classes/com/mine/A.class': 'x', 'BOOT-INF/classes/org/vendored/B.class': 'x', 'org/loader/C.class': 'x' }));
  const problems = generateNotices(f).problems.join('\n');
  assert.match(problems, /1 file\(s\) like BOOT-INF\/classes\/org\/vendored\/B\.class are in BOOT-INF\/classes but not under a ChessProbe root/);
  assert.match(problems, /1 file\(s\) like org\/loader\/C\.class are at the root of the backend archive but not covered by a component/);
  assert.equal(problems.includes('com/mine/A.class'), false);
});

test('a licence text kept in a file that is not valid UTF-8 keeps its characters', () => {
  const latin1 = Buffer.from('Copyright (c) Jos\xe9 Mu\xf1oz\nLicense text', 'latin1');
  const f = fixture({ jars: { 'enc-1.jar': { 'META-INF/LICENSE': latin1 } }, policy: { jars: { 'enc-1.jar': entry() } } });
  const { text } = generateNotices(f);
  assert.match(text, /Copyright \(c\) José Muñoz/);
  assert.equal(text.includes('\uFFFD'), false);
});

test('a dual-licensed library keeps both options and records no election the project has not made', () => {
  const f = fixture({ jars: { 'delta-1.0.jar': { 'd/D.class': 'x' } }, policy: { jars: { 'delta-1.0.jar': entry({ spdx: 'EPL-2.0 OR LGPL-2.1-only', evidence: 'upstream', election: null }) } } });
  assert.match(generateNotices(f).text, /Licence: EPL-2\.0 OR LGPL-2\.1-only \(the project has not yet chosen among these options, see issue #1026\)/);
});

test('licence files at the jar root or under licenses/ are found, and a NOTICE is never taken for the licence text', () => {
  const f = fixture({ jars: { 'root-1.jar': { LICENSE: 'ROOT LICENCE', 'NOTICE.txt': 'ROOT NOTICE' }, 'dir-1.jar': { 'licenses/LICENSE-EPL-2.0.txt': 'DIR LICENCE' }, 'only-notice-1.jar': { 'META-INF/NOTICE': 'ONLY NOTICE' } }, policy: { jars: { 'root-1.jar': entry(), 'dir-1.jar': entry(), 'only-notice-1.jar': entry() } } });
  const { text, gaps } = generateNotices(f);
  assert.match(text, /ROOT LICENCE/);
  assert.match(text, /ROOT NOTICE/);
  assert.match(text, /DIR LICENCE/);
  assert.deepEqual(gaps, ['only-notice 1 (MIT)']);
});

test('a licence text shared by several libraries is titled by all of them, written once and output is deterministic', () => {
  const make = () => fixture({ jars: { 'b-1.jar': { 'META-INF/LICENSE': 'SHARED' }, 'a-1.jar': { 'META-INF/LICENSE': 'SHARED\n' } }, policy: { jars: { 'a-1.jar': entry(), 'b-1.jar': entry() } } });
  const one = generateNotices(make());
  assert.match(one.text, /### T1: Licence text as shipped inside: a 1, b 1/);
  assert.equal(one.texts.length, 1);
  assert.equal(one.text.split('SHARED').length - 1, 1);
  assert.equal(generateNotices(make()).text, one.text);
});

// ---- npm and the interface ------------------------------------------------------------------------------------------
test('the production closure follows dependencies, optional and peer dependencies as Node resolves them', () => {
  const lock = {
    '': { dependencies: { app: '1' } },
    'node_modules/app': { version: '1', dependencies: { shared: '1', 'nested-only': '1' }, optionalDependencies: { native: '1' }, peerDependencies: { peer: '1' } },
    'node_modules/shared': { version: '1' },
    'node_modules/native': { version: '1', optional: true },
    'node_modules/peer': { version: '1' },
    'node_modules/app/node_modules/nested-only': { version: '1', dependencies: { shared: '1' } },
    'node_modules/devonly': { version: '1', dev: true },
  };
  assert.deepEqual([...productionClosure(lock).values()].map((p) => p.name).sort(), ['app', 'native', 'nested-only', 'peer', 'shared']);
});

test('adversarial: a newly shipped npm package, a changed version, a stale entry and an unknown licence all fail', () => {
  const lock = { '': { dependencies: { app: '1', other: '1' } }, 'node_modules/app': { version: '2.0.0', license: 'MIT', dependencies: { extra: '1' } }, 'node_modules/other': { version: '1.0.0', license: 'GPL-3.0-only' }, 'node_modules/extra': { version: '1.0.0', license: 'MIT' } };
  const policy = { npm: { app: { version: '1.0.0', spdx: 'MIT' }, gone: { version: '1.0.0', spdx: 'MIT' }, other: { version: '1.0.0', spdx: 'MIT' } }, npmExcluded: [] };
  const problems = checkNpmInventory({ packages: lock, policy }).join('\n');
  assert.match(problems, /npm package extra 1\.0\.0 .* is a production dependency but is neither listed as shipped nor covered by an exclusion rule/);
  assert.match(problems, /npm package app 2\.0\.0 \(node_modules\/app\) is in the production closure but the policy reviewed 1\.0\.0/);
  assert.match(problems, /gone is listed as shipped but is not a production dependency/);
  assert.match(problems, /npm package other \(node_modules\/other\): package-lock\.json says GPL-3\.0-only but the policy says MIT/);
});

test('npm exclusions need a reason and evidence, apply to named packages and must not go stale', () => {
  const lock = { '': { dependencies: { app: '1' } }, 'node_modules/app': { version: '1', license: 'MIT', optionalDependencies: { '@img/a': '1', '@img/b': '1' } }, 'node_modules/@img/a': { version: '1', license: 'Apache-2.0' }, 'node_modules/@img/b': { version: '1', license: 'LGPL-3.0-or-later' } };
  const policy = { npm: { app: { version: '1', spdx: 'MIT' } }, npmExcluded: [{ match: '@img/*', reason: 'r', evidence: 'e' }] };
  assert.deepEqual(checkNpmInventory({ packages: lock, policy }), []);
  assert.match(checkNpmInventory({ packages: lock, policy: { ...policy, npmExcluded: [{ match: '@img/*' }] } }).join(), /needs a reason and its evidence/);
  assert.match(checkNpmInventory({ packages: lock, policy: { ...policy, npmExcluded: [...policy.npmExcluded, { match: 'ghost', reason: 'r', evidence: 'e' }] } }).join(), /ghost matches no production dependency any more/);
});

test('adversarial: a build tool whose output ships is checked against the lockfile but is not a production dependency', () => {
  const lock = { '': { dependencies: {} }, 'node_modules/tw': { version: '4.0.0', license: 'MIT', dev: true } };
  assert.deepEqual(checkNpmInventory({ packages: lock, policy: { npm: { tw: { version: '4.0.0', spdx: 'MIT', buildTool: true } }, npmExcluded: [] } }), []);
  assert.match(checkNpmInventory({ packages: lock, policy: { npm: { tw: { version: '3.0.0', spdx: 'MIT', buildTool: true } }, npmExcluded: [] } }).join(), /build tool tw is 4\.0\.0 in package-lock\.json but the policy reviewed 3\.0\.0/);
});

test('the interface export: native binaries, undeclared assets, banners naming unknown packages and fonts are checked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ui-'));
  const put = (rel, content) => { mkdirSync(join(dir, rel.split('/').slice(0, -1).join('/') || '.'), { recursive: true }); writeFileSync(join(dir, rel), content); };
  const policy = { npm: { tailwindcss: { version: '1' } }, embedded: [], fonts: [], assets: [{ pattern: 'sounds/*.wav', status: 'pending', issue: 1 }, { pattern: 'extra.svg', status: 'pending', issue: 1, optional: true }] };
  put('index.html', '<html/>');
  put('a.js', 'console.log(1)');
  put('s.css', '/*! tailwindcss v4.3.3 | MIT License | https://tailwindcss.com */a{}');
  put('sounds/move.wav', 'RIFF');
  assert.deepEqual(checkExport({ uiDir: dir, policy }), []);
  put('mystery.png', 'x');
  put('addon.node', 'x');
  put('engine.wasm', 'x');
  put('b.js', '/*! sneaky-lib v1.0.0 | MIT License */var a=1');
  put('c.js', '/** @license Copyright (c) Somebody */var a=2');
  const problems = checkExport({ uiDir: dir, policy }).join('\n');
  assert.match(problems, /mystery\.png: an asset of type \.png ships/);
  assert.match(problems, /addon\.node: a native or WebAssembly binary ships/);
  assert.match(problems, /engine\.wasm: a native or WebAssembly binary ships/);
  assert.match(problems, /b\.js: a licence or copyright comment names no package/);
  assert.match(problems, /c\.js: a licence or copyright comment names no package/);
  const stale = checkExport({ uiDir: dir, policy: { ...policy, assets: [...policy.assets, { pattern: 'gone/*.mp3', status: 'pending', issue: 1 }] } }).join('\n');
  assert.match(stale, /asset rule gone\/\*\.mp3 matches no shipped file/);
  assert.match(checkExport({ uiDir: join(dir, 'nowhere'), policy }).join(), /does not exist/);
});

const shippedFont = join(root, 'frontend', 'out', '_next', 'static', 'media');
test('a WOFF2 font is identified by the family, version and copyright in its name table; the shipped fonts match the policy', { skip: !existsSync(shippedFont) ? 'no interface export (frontend/out)' : false }, async () => {
  const files = readdirSync(shippedFont).filter((f) => f.endsWith('.woff2'));
  assert.ok(files.length > 0);
  const families = new Set();
  for (const f of files) {
    const names = readWoff2Names(readFileSync(join(shippedFont, f)));
    const font = policyFile.fonts.find((p) => p.family === names.family);
    assert.ok(font, `${f}: ${names.family} not in the policy`);
    assert.ok(names.version.startsWith(font.versionPrefix), `${f}: ${names.version}`);
    assert.equal(names.copyright, font.copyrightInFont, f);
    families.add(names.family);
  }
  assert.deepEqual([...families].sort(), policyFile.fonts.map((f) => f.family).sort());
  assert.throws(() => readWoff2Names(Buffer.from('not a font')), /not a WOFF2 font/);
});

test('a module\'s package is named from its path: scoped, nested, loader-prefixed, Windows and Next\'s vendored copies', () => {
  const cases = {
    '/a/node_modules/react/index.js': 'react',
    '/a/node_modules/@dnd-kit/core/dist/core.js': '@dnd-kit/core',
    '/a/node_modules/next/node_modules/@swc/helpers/esm/x.js': '@swc/helpers',
    '/a/node_modules/next/dist/client/index.js': 'next',
    '/a/node_modules/next/dist/compiled/react-dom/cjs/x.js': 'next/dist/compiled/react-dom',
    '/a/node_modules/next/dist/compiled/@next/react-refresh-utils/x.js': 'next/dist/compiled/@next/react-refresh-utils',
    'css|/a/node_modules/next/dist/build/loader.js??x!/a/node_modules/lib/style.css?v=1': 'lib',
    'C:\\a\\node_modules\\chess.js\\dist\\chess.js': 'chess.js',
    '/a/src/app/page.tsx': undefined,
    'webpack/runtime/chunk loaded': undefined,
  };
  for (const [resource, want] of Object.entries(cases)) assert.equal(packageOf(resource), want, resource);
});

test('adversarial: a package compiled into a chunk that the policy does not list fails, including a concatenated one', () => {
  const policy = { npm: { react: {} }, embedded: [{ modules: ['next/dist/compiled/process'] }] };
  assert.deepEqual(checkBundled(['/n/node_modules/react/a.js', '/n/node_modules/next/dist/compiled/process/b.js', '/src/c.ts'], policy), []);
  const chunk = [{ modules: [{ resource: '/n/node_modules/newlib/i.js' }, { nameForCondition: () => '/n/node_modules/next/dist/compiled/buffer/i.js' }] }];
  const resources = chunkResources({ chunks: [1], chunkGraph: { getChunkModulesIterable: () => chunk } });
  const problems = checkBundled(resources, policy).join('\n');
  assert.match(problems, /newlib is compiled into the interface but is not in 'npm'/);
  assert.match(problems, /next\/dist\/compiled\/buffer is compiled into the interface but no 'embedded' entry/);
});

test('every vendored module the real policy names is a directory of next/dist/compiled the policy reviewed', () => {
  for (const m of policyFile.embedded.flatMap((e) => e.modules ?? [])) assert.ok(policyFile.nextCompiled.dirs.includes(m.slice('next/dist/compiled/'.length)), m);
});

test('adversarial: licence files with unusual names or paths are all read (FastDoubleParser-LICENSE, META-INF/licenses/ASM)', () => {
  const f = fixture({ jars: { 'multi-1.jar': { 'META-INF/LICENSE': 'MAIN', 'META-INF/Third-LICENSE': 'THIRD PARTY MIT', 'META-INF/licenses/ASM': 'ASM BSD', 'META-INF/NOTICE': 'N' } }, policy: { jars: { 'multi-1.jar': entry() } } });
  const { text, problems } = generateNotices(f);
  assert.deepEqual(problems, []);
  for (const wanted of ['MAIN', 'THIRD PARTY MIT', 'ASM BSD']) assert.ok(text.includes(wanted), wanted);
  const big = fixture({ jars: { 'big-1.jar': { 'META-INF/LICENSE': 'x'.repeat(400_000) } }, policy: { jars: { 'big-1.jar': entry() } } });
  assert.match(generateNotices(big).problems.join('\n'), /META-INF\/LICENSE looks like a licence file but is empty or larger than/);
});

test('adversarial: the policy is compared with the licence the jar itself declares', () => {
  const pom = (name) => `<project><licenses><license><name>${name}</name></license></licenses></project>`;
  const jar = (name) => ({ LICENSE: 'L', 'META-INF/maven/g/a/pom.xml': pom(name) });
  const wrong = fixture({ jars: { 'a-1.jar': jar('The Apache Software License, Version 2.0') }, policy: { jars: { 'a-1.jar': entry({ spdx: 'MIT' }) } } });
  assert.match(generateNotices(wrong).problems.join('\n'), /the jar's own metadata names Apache-2\.0 but the policy says MIT/);
  const right = fixture({ jars: { 'a-1.jar': jar('The Apache Software License, Version 2.0') }, policy: { jars: { 'a-1.jar': entry({ spdx: 'Apache-2.0 AND MIT' }) } } });
  assert.deepEqual(generateNotices(right).problems, []);
  const lgpl = fixture({ jars: { 'h-1.jar': jar('GNU Lesser General Public License v2.1 or later') }, policy: { jars: { 'h-1.jar': entry({ spdx: 'Apache-2.0' }) } } });
  assert.match(generateNotices(lgpl).problems.join('\n'), /metadata names LGPL-2\.1 but the policy says Apache-2\.0/);
  const z = readZip(zip({ 'META-INF/MANIFEST.MF': 'Bundle-License: https://www.eclipse.org/legal/epl-2.0\n', 'META-INF/maven/x/y/pom.xml': pom('Eclipse Distribution License - v 1.0') }));
  assert.deepEqual([...metadataLicences(z, (n) => z.read(n).toString())].sort(), ['BSD-3-Clause', 'EPL-2.0']);
});

test('adversarial: two copies of one npm package at different versions are both checked', () => {
  const lock = { '': { dependencies: { lib: '1' } }, 'node_modules/lib': { version: '1.0.0', license: 'MIT', dependencies: { child: '1' } }, 'node_modules/child': { version: '1.0.0', license: 'MIT', dependencies: { lib: '2' } }, 'node_modules/child/node_modules/lib': { version: '2.0.0', license: 'GPL-3.0-only' } };
  const problems = checkNpmInventory({ packages: lock, policy: { npm: { lib: { version: '1.0.0', spdx: 'MIT' }, child: { version: '1.0.0', spdx: 'MIT' } }, npmExcluded: [] } }).join('\n');
  assert.match(problems, /npm package lib 2\.0\.0 \(node_modules\/child\/node_modules\/lib\) is in the production closure but the policy reviewed 1\.0\.0/);
  assert.match(problems, /lib \(node_modules\/child\/node_modules\/lib\): package-lock\.json says GPL-3\.0-only but the policy says MIT/);
});

test('adversarial: a Next.js upgrade that changes its vendored modules stops staging until reviewed', () => {
  const next = { version: '16.0.0', licence: 'NEXT', compiled: ['process', 'react', 'brand-new'] };
  const policy = { jars: { 'a-1.jar': entry() }, npm: { next: { version: '16.0.0', spdx: 'MIT' } }, nextCompiled: { version: '16.0.0', dirs: ['process', 'react'] } };
  const f = fixture({ jars: { 'a-1.jar': { LICENSE: 'A' } }, npm: { next }, policy });
  assert.match(generateNotices(f).problems.join('\n'), /next\/dist\/compiled changed \(next 16\.0\.0, reviewed 16\.0\.0; added: brand-new; removed: none\)/);
  f.policy.nextCompiled.dirs = ['brand-new', 'process', 'react'];
  assert.deepEqual(generateNotices(f).problems, []);
  f.policy.nextCompiled.version = '15.0.0';
  assert.match(generateNotices(f).problems.join('\n'), /next 16\.0\.0, reviewed 15\.0\.0/);
});

test('generateNotices scans the interface export it is given, and refuses a pending asset the notices would not mention', () => {
  const ui = mkdtempSync(join(tmpdir(), 'ui-'));
  writeFileSync(join(ui, 'mystery.png'), 'x');
  const f = fixture({ jars: { 'a-1.jar': { LICENSE: 'A' } }, policy: { jars: { 'a-1.jar': entry() } } });
  assert.match(generateNotices({ ...f, uiDir: ui }).problems.join('\n'), /mystery\.png: an asset of type \.png ships/);
  assert.deepEqual(generateNotices(f).problems, []);
  const pending = fixture({ jars: { 'a-1.jar': { LICENSE: 'A' } }, policy: { jars: { 'a-1.jar': entry() }, assets: [{ pattern: '*.png', status: 'pending', issue: 77 }], pending: [] } });
  assert.match(generateNotices(pending).problems.join('\n'), /asset rule \*\.png is pending on issue #77 but no entry of pending names it/);
});

test('every licence entry is checked: npm packages, embedded components and the archive root', () => {
  const f = fixture({ jars: { 'a-1.jar': { LICENSE: 'A' } }, npm: { pkg: { version: '1.0.0', licence: 'P' } }, policy: { jars: { 'a-1.jar': entry() }, npm: { pkg: { version: '1.0.0', spdx: 'Proprietary' } }, embedded: [{ name: 'vend', version: '1', spdx: 'Weird-1.0', textFile: 'MIT-core-js-3.38.1.txt', note: 'n' }] } });
  const problems = generateNotices(f).problems.join('\n');
  assert.match(problems, /npm package pkg: "Proprietary" is not a licence the project has reviewed/);
  assert.match(problems, /embedded component vend: "Weird-1.0" is not a licence the project has reviewed/);
});

test('a licence that is only copyleft is refused, and a copyleft option needs a reviewed alternative', () => {
  assert.match(licenceProblem('GPL-2.0-only WITH Classpath-exception-2.0'), /every alternative is copyleft/);
  assert.equal(licenceProblem('EPL-2.0 OR GPL-2.0-only WITH Classpath-exception-2.0'), undefined);
});

test('the ZIP reader refuses a local header with another name than the directory, and an encrypted entry', () => {
  const a = zip({ 'a.txt': 'abc' });
  a.write('b', 30);
  assert.throws(() => readZip(a).read('a.txt'), /another name in its local header/);
  const enc = zip({ 'a.txt': 'abc' });
  enc.writeUInt16LE(1, 6);
  assert.throws(() => readZip(enc).read('a.txt'), /is encrypted/);
});

test('adversarial: a licence a jar declares that no rule recognises, or that the policy does not list, fails', () => {
  const manifest = (name) => ({ LICENSE: 'L', 'META-INF/MANIFEST.MF': `Manifest-Version: 1.0\nBundle-License: ${name}\n` });
  const run = (name, spdx = 'Apache-2.0') => generateNotices(fixture({ jars: { 'a-1.jar': manifest(name) }, policy: { jars: { 'a-1.jar': entry({ spdx }) } } })).problems.join('\n');
  assert.match(run('Strange Custom Licence'), /declares the licence "Strange Custom Licence", which no rule in notices\.mjs recognises/);
  for (const [name, token] of [['GNU General Public License, version 2', 'GPL-unspecified'], ['CDDL-1.1', 'CDDL-1.1'], ['EPL-1.0', 'EPL-1.0'], ['MPL 2.0', 'MPL-2.0'], ['BSD-style', 'BSD-unspecified'], ['Apache Software License, Version 1.1', 'Apache-1.1'], ['LGPL v3', 'LGPL-3.0']]) {
    assert.match(run(name), new RegExp(`metadata names ${token} but the policy says Apache-2\\.0`), name);
  }
  assert.equal(run('The Apache Software License, Version 2.0'), '');
  assert.equal(run('GNU Lesser General Public License v2.1 or later', 'LGPL-2.1-or-later'), '');
});

test('a dual-licensed library whose election is still open gets the standard text of each option; an archive with no libraries fails', () => {
  const f = fixture({ jars: { 'dual-1.jar': { LICENSE: 'OWN' } }, policy: { jars: { 'dual-1.jar': entry({ spdx: 'EPL-2.0 OR LGPL-2.1-only', evidence: 'upstream', election: null }) } } });
  const { text } = generateNotices(f);
  assert.match(text, /Licence text of the option EPL-2\.0: T\d+ \(standard text\)/);
  assert.match(text, /Licence text of the option LGPL-2\.1: T\d+ \(standard text\)/);
  assert.match(generateNotices(fixture({ jars: {}, policy: { jars: {} } })).problems.join('\n'), /has no BOOT-INF\/lib\/\*\.jar entries/);
});

// ---- the reviewed policy --------------------------------------------------------------------------------------------
test('the reviewed policy is well formed and covers the whole production closure of the frontend lockfile', () => {
  for (const [file, e] of Object.entries(policyFile.jars)) {
    assert.match(file, /^.+-\d.*\.jar$/, file);
    assert.equal(licenceProblem(e.spdx), undefined, `${file}: ${e.spdx}`);
    assert.ok(e.group, file);
    assert.ok(['artifact', 'published POM', 'sources', 'upstream'].includes(e.evidence), `${file}: evidence`);
    // A choice between licences is the owner's (#1026): an election is one of the options the library itself offers and says where.
    if (e.election) {
      assert.ok(e.spdx.split(/\s+OR\s+/).includes(e.election), `${file}: ${e.election} is not an option of ${e.spdx}`);
      assert.ok(e.electionEvidence, `${file}: an election needs its evidence`);
    }
    if (/\bOR\b/.test(e.spdx)) assert.notStrictEqual(e.election, undefined, `${file}: dual-licensed: the election must be recorded (or explicitly null while undecided)`);
  }
  assert.deepEqual(checkNpmInventory({ packages: realLock, policy: policyFile }), []);
  for (const e of policyFile.embedded) assert.equal(licenceProblem(e.spdx), undefined, e.name);
  assert.ok(policyFile.pending.every((p) => Number.isInteger(p.issue)));
  assert.ok(policyFile.jars['networkanalysis-1.3.0.jar'].embeds.some((e) => e.name === 'fastutil'), 'the fastutil classes embedded in networkanalysis must stay recorded');
  assert.ok(policyFile.embedded.some((e) => /whatwg-fetch/.test(e.name)) && policyFile.embedded.some((e) => /object-assign/.test(e.name)), 'the polyfills chunk packages must stay listed');
});

test('an npm package must be installed at the reviewed version and carry a licence file', () => {
  const lib = { jars: { 'a-1.0.jar': entry() } };
  const policy = (npm) => ({ ...lib, npm });
  const ok = fixture({ jars: { 'a-1.0.jar': { LICENSE: 'A' } }, npm: { left: { version: '1.0.0', licence: 'MIT\nCopyright Left' }, bare: { version: '1.0.0' } }, policy: policy({ left: { version: '1.0.0', spdx: 'MIT' }, bare: { version: '1.0.0', spdx: 'MIT' } }) });
  assert.deepEqual(generateNotices(ok).problems, ['npm package bare has no licence file']);
  const moved = fixture({ jars: { 'a-1.0.jar': { LICENSE: 'A' } }, npm: { left: { version: '1.0.1', licence: 'MIT' } }, policy: policy({ left: { version: '1.0.0', spdx: 'MIT' } }) });
  assert.match(generateNotices(moved).problems.join('\n'), /npm package left is 1\.0\.1 .*policy reviewed 1\.0\.0/);
  const missing = fixture({ jars: { 'a-1.0.jar': { LICENSE: 'A' } }, npm: {}, lock: { '': { dependencies: { left: '1' } }, 'node_modules/left': { version: '1.0.0', license: 'MIT' } }, policy: policy({ left: { version: '1.0.0', spdx: 'MIT' } }) });
  assert.match(generateNotices(missing).problems.join('\n'), /npm package left is in the policy but not installed/);
});

test('an embedded component needs its licence text', () => {
  const dummy = { 'a-1.jar': { 'META-INF/LICENSE': 'A' } };
  const policy = { jars: { 'a-1.jar': entry() }, npm: { host: { version: '1.0.0', spdx: 'MIT' } }, embedded: [{ name: 'vendored', version: '1', spdx: 'MIT', textPath: 'host/LICENSE', note: 'n' }, { name: 'filed', version: '2', spdx: 'MIT', textFile: 'MIT-core-js-3.38.1.txt', note: 'n' }] };
  const missing = fixture({ jars: dummy, npm: { host: { version: '1.0.0' } }, policy });
  assert.match(generateNotices(missing).problems.join('\n'), /embedded component vendored: its licence text \(host\/LICENSE\) was not found/);
  const ok = fixture({ jars: dummy, npm: { host: { version: '1.0.0', licence: 'HOST LICENCE' } }, policy });
  const r = generateNotices(ok);
  assert.deepEqual(r.problems, []);
  assert.match(r.text, /### vendored 1/);
  assert.match(r.text, /HOST LICENCE/);
  assert.match(r.text, /Denis Pushkarev/);
});

// ---- elections, build profiles and the interface-only scope ---------------------------------------------------------
test('an election is written with its evidence and the licence text of the chosen option only', () => {
  const f = fixture({ jars: { 'dual-1.jar': { 'd/D.class': 'x' } }, policy: { jars: { 'dual-1.jar': entry({ spdx: 'EPL-2.0 OR LGPL-2.1-only', evidence: 'upstream', election: 'EPL-2.0', electionEvidence: 'its parent POM lists both' }) } } });
  const { text, problems } = generateNotices(f);
  assert.deepEqual(problems, []);
  assert.match(text, /Licence: EPL-2\.0 OR LGPL-2\.1-only \(the project takes EPL-2\.0; its parent POM lists both\)/);
  assert.match(text, /EPL-2\.0 \(standard text/);
  assert.equal(/GNU LESSER GENERAL PUBLIC LICENSE/.test(text), false, 'the LGPL option was not elected, so its text is not carried');
});

test('adversarial: an election the library does not offer, a copyleft-only election or one without evidence fails', () => {
  const run = (election, electionEvidence, spdx = 'EPL-2.0 OR LGPL-2.1-only') => generateNotices(fixture({ jars: { 'dual-1.jar': { 'd/D.class': 'x' } }, policy: { jars: { 'dual-1.jar': entry({ spdx, evidence: 'upstream', election, electionEvidence }) } } })).problems.join('\n');
  assert.match(run('Apache-2.0', 'x'), /election Apache-2\.0 is not one of the options the library offers/);
  assert.match(run('EPL-2.0', undefined), /an election needs electionEvidence/);
  assert.match(run('GPL-2.0-only', 'x', 'EPL-2.0 OR GPL-2.0-only'), /is not one of the options|not a licence the project has reviewed/);
});

test('a library with profiles is expected only in those builds; without a backend jar only the interface is covered', () => {
  const policy = { jars: { 'a-1.jar': entry(), 'b-1.jar': entry({ profiles: ['desktop'] }) } };
  const f = fixture({ jars: { 'a-1.jar': { LICENSE: 'MIT TEXT', 'a/A.class': 'x' } }, policy });
  assert.deepEqual(generateNotices({ ...f, profile: 'docker' }).problems, []);
  assert.match(generateNotices({ ...f, profile: 'desktop' }).problems.join('\n'), /lists b-1\.jar, which no longer ships/);
  const web = generateNotices({ ...f, backendJar: undefined });
  assert.deepEqual(web.problems, []);
  assert.equal(web.text.includes('## Java libraries'), false);
  assert.match(web.text, /## Interface components/);
});

test('artwork and generated media are listed with the licence text exactly as the policy names it', () => {
  const f = fixture({ jars: { 'a-1.jar': { LICENSE: 'MIT TEXT', 'a/A.class': 'x' } }, policy: { jars: { 'a-1.jar': entry() }, artwork: [{ name: 'Pieces', author: 'A', spdx: 'BSD-3-Clause', option: 'BSD licence', offered: 'several', source: 'S', licenceSource: 'U', retrieved: '2026-12-12', textFile: 'BSD-3-cburnett-chess-pieces.txt', where: 'W' }], generated: [{ name: 'Sounds', generator: 'scripts/generate-sounds.mjs', spdx: 'MIT', note: 'n', where: 'W' }] } });
  const { text, problems } = generateNotices(f);
  assert.deepEqual(problems, []);
  assert.match(text, /## Artwork[\s\S]*### Pieces[\s\S]*Used under: BSD-3-Clause/);
  assert.match(text, /Redistribution and use in source and binary forms/);
  assert.match(text, /## Generated media[\s\S]*scripts\/generate-sounds\.mjs/);
  const missing = structuredClone(f.policy);
  missing.artwork[0].textFile = 'nope.txt';
  assert.match(generateNotices({ ...f, policy: missing }).problems.join('\n'), /licenses\/texts\/nope\.txt is missing/);
});

test('the Cburnett licence text is the published BSD text, whole', () => {
  const text = readFileSync(join(textsDir, 'BSD-3-cburnett-chess-pieces.txt'), 'utf8');
  for (const part of ['Copyright \u00a9 The author', 'Redistributions of source code must retain the above copyright notice', 'Redistributions in binary form must reproduce the above copyright notice', 'Neither the name of The author nor the names of its contributors', 'This software is provided by The author and contributors "as is"', 'even if advised of the possibility of such damage.']) assert.ok(text.includes(part), part);
  const piece = policyFile.artwork.find((a) => a.textFile === 'BSD-3-cburnett-chess-pieces.txt');
  assert.ok(piece && piece.spdx === 'BSD-3-Clause' && /Cburnett/.test(piece.author) && piece.retrieved && piece.licenceSource);
});

test('runtime components outside the jars are listed for their profile with their texts, and a changed text fails', () => {
  const sha = (file) => createHash('sha256').update(readFileSync(join(textsDir, file))).digest('hex');
  const component = { name: 'Mantle', version: 'a commit', spdx: 'MIT', textFile: 'MIT-Mantle-2a8e2123.md', sha256: sha('MIT-Mantle-2a8e2123.md'), where: 'macOS', source: 'https://example.org', evidence: 'e', profiles: ['desktop'] };
  const ffmpeg = { name: 'libffmpeg', version: 'v', spdx: 'LGPL-2.1-or-later', standard: 'LGPL-2.1', where: 'all', source: 'https://example.org', evidence: 'e', profiles: ['desktop'] };
  const f = fixture({ jars: { 'a-1.jar': { LICENSE: 'MIT TEXT', 'a/A.class': 'x' } }, policy: { jars: { 'a-1.jar': entry() }, runtimeComponents: [component, ffmpeg] } });
  const desktop = generateNotices({ ...f, profile: 'desktop' });
  assert.deepEqual(desktop.problems, []);
  assert.match(desktop.text, /## Runtime components outside the jars and packages above[\s\S]*### Mantle[\s\S]*### libffmpeg/);
  assert.match(desktop.text, /Copyright \(c\) GitHub, Inc\./);
  assert.match(desktop.text, /GNU LESSER GENERAL PUBLIC LICENSE/);
  assert.equal(generateNotices({ ...f, profile: 'docker' }).text.includes('## Runtime components'), false, 'the Docker build does not ship them');
  const changed = structuredClone(f.policy);
  changed.runtimeComponents[0].sha256 = 'f'.repeat(64);
  assert.match(generateNotices({ ...f, policy: changed, profile: 'desktop' }).problems.join(), /MIT-Mantle-2a8e2123\.md does not match its recorded SHA-256/);
  const missing = structuredClone(f.policy);
  missing.runtimeComponents[0].textFile = 'nope.md';
  assert.match(generateNotices({ ...f, policy: missing, profile: 'desktop' }).problems.join(), /its licence text was not found/);
});

// ---- the real artifacts: skipped when they are not built, required where CI builds them ------------------------------
const frontendDir = join(root, 'frontend');
const uiDir = join(frontendDir, 'out');
const libs = join(root, 'backend', 'build', 'libs');
const realJar = existsSync(libs) ? readdirSync(libs).map((f) => join(libs, f)).find((f) => f.endsWith('.jar') && !f.endsWith('-plain.jar')) : undefined;
const wantUi = Boolean(process.env.CHESSPROBE_REQUIRE_UI);
const wantJar = Boolean(process.env.CHESSPROBE_REQUIRE_JAR);
const noInterface = !existsSync(join(frontendDir, 'node_modules')) || !existsSync(uiDir) ? 'no frontend/node_modules or demo export (frontend/out)' : false;

test('the notices for the real interface export (the demo and website) are complete', { skip: noInterface && !wantUi }, () => {
  assert.equal(noInterface, false, 'CHESSPROBE_REQUIRE_UI is set, so frontend/node_modules and the demo export must exist');
  const { text, problems } = generateNotices({ frontendDir, uiDir, policy: policyFile, textsDir });
  assert.deepEqual(problems, []);
  for (const wanted of ['### react-chessboard', '### chess.js', '## Artwork', 'Cburnett', '## Generated media', '## Fonts', 'Material Symbols Outlined']) assert.ok(text.includes(wanted), wanted);
  assert.equal(text.includes('Copyright (c) 2026 ChessProbe contributors'), false, 'the MIT notice of the project must not appear inside third-party notices');
  assert.equal(generateNotices({ frontendDir, uiDir, policy: policyFile, textsDir }).text, text, 'deterministic');
});

test('the notices for the real backend jar (the Docker build) carry the six elections', { skip: !realJar && !wantJar }, () => {
  assert.ok(realJar, 'CHESSPROBE_REQUIRE_JAR is set, so backend/build/libs must hold the built jar');
  // The desktop build has the SQLite driver; the Docker build does not.
  const profile = readZip(readFileSync(realJar)).has('BOOT-INF/lib/sqlite-jdbc-3.49.1.0.jar') ? 'desktop' : 'docker';
  const { text, problems, shipped } = generateNotices({ backendJar: realJar, frontendDir, policy: policyFile, textsDir, profile });
  assert.deepEqual(problems.filter((p) => !/npm package|package-lock|embedded component/.test(p)), []);
  assert.equal(shipped.length, Object.keys(policyFile.jars).filter((f) => !policyFile.jars[f].profiles || policyFile.jars[f].profiles.includes(profile)).length);
  for (const [artifact, option] of [['logback-classic', 'EPL-2.0'], ['logback-core', 'EPL-2.0'], ['jakarta.annotation-api', 'EPL-2.0'], ['jakarta.transaction-api', 'EPL-2.0'], ['jakarta.persistence-api', 'BSD-3-Clause'], ['jakarta.activation-api', 'BSD-3-Clause']]) {
    const at = text.indexOf(`### ${artifact} `);
    assert.ok(at >= 0, `${artifact} is in the notices`);
    const next = text.indexOf('\n### ', at + 4);
    assert.ok(text.slice(at, next < 0 ? undefined : next).includes(`the project takes ${option}`), artifact);
  }
  assert.equal(text.includes('not yet chosen among these options'), false);
  assert.equal(text.includes('Copyright (c) 2026 ChessProbe contributors'), false);
});
