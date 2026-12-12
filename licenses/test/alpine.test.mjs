import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildAlpineNotices } from '../build-alpine-notices.mjs';
import { checkAlpine, expectedFiles, licenceIds, parseApkDb } from '../lib/alpine.mjs';

const root = join(import.meta.dirname, '..', '..');
const textsDir = join(root, 'licenses', 'texts', 'alpine');
const policy = JSON.parse(readFileSync(join(root, 'licenses', 'alpine.json'), 'utf8'));
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ---- the checks themselves, on small synthetic images ---------------------------------------------------------------
const record = (P, V, L, o = P) => `P:${P}\nV:${V}\nL:${L}\no:${o}\nU:https://example.org/${o}\nc:abc123\n`;
const source = { url: 's', sha512: 'a'.repeat(128), sha512Verified: 'test' };
const db = (...records) => parseApkDb(records.join('\n'));
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'alpine-'));
  mkdirSync(join(dir, 'notices', 'mit-lib'), { recursive: true });
  const gpl = Buffer.from('GNU GENERAL PUBLIC LICENSE '.repeat(20));
  const mit = Buffer.from('Copyright (c) Someone\nPermission is hereby granted ...');
  writeFileSync(join(dir, 'GPL-2.0.txt'), gpl);
  writeFileSync(join(dir, 'notices', 'mit-lib', 'LICENSE'), mit);
  writeFileSync(join(dir, 'notices', 'pd.txt'), 'in the public domain');
  const policy = {
    licences: {
      'GPL-2.0-only': { text: 'GPL-2.0.txt', sha256: sha(gpl), source: 'https://example.org/gpl' },
      MIT: { packageNotice: true, reason: 'names the holder' },
      'Public-Domain': { none: { justification: 'the upstream file says so', evidence: 'notices/pd.txt' } },
    },
    origins: {
      busybox: { version: '1-r0', commit: 'abc123', upstream: 'u', apkbuild: 'a', source, packages: { busybox: 'GPL-2.0-only' }, notices: [] },
      'mit-lib': { version: '2-r0', commit: 'abc123', upstream: 'u', apkbuild: 'a', source, packages: { 'mit-lib': 'MIT' }, notices: [{ file: 'notices/mit-lib/LICENSE', from: 'LICENSE of the archive', member: 'mit-lib-2/LICENSE', sha256: sha(mit), covers: ['MIT'] }] },
      tz: { version: '3-r0', commit: 'abc123', upstream: 'u', apkbuild: 'a', source, packages: { tz: 'Public-Domain' }, notices: [] },
    },
  };
  const packages = db(record('busybox', '1-r0', 'GPL-2.0-only'), record('mit-lib', '2-r0', 'MIT'), record('tz', '3-r0', 'Public-Domain'));
  return { dir, policy, packages };
}
const problemsOf = ({ packages, policy: p, dir }) => checkAlpine({ packages, policy: p, textsDir: dir }).problems.join('\n');

test('licence expressions are split into identifiers', () => {
  assert.deepEqual(licenceIds('MIT AND BSD-2-Clause AND GPL-2.0-or-later'), ['MIT', 'BSD-2-Clause', 'GPL-2.0-or-later']);
  assert.deepEqual(licenceIds('(FTL OR GPL-2.0-or-later)'), ['FTL', 'GPL-2.0-or-later']);
});

test('a consistent synthetic image passes', () => {
  const f = fixture();
  assert.equal(problemsOf(f), '');
});

test('adversarial: an installed package that the policy does not list, and a listed one that is not installed, fail', () => {
  const f = fixture();
  assert.match(problemsOf({ ...f, packages: [...f.packages, ...db(record('newpkg', '1-r0', 'MIT'))] }), /newpkg 1-r0 is installed but not in licenses\/alpine\.json/);
  assert.match(problemsOf({ ...f, packages: f.packages.filter((p) => p.P !== 'tz') }), /lists tz, which is not installed/);
  assert.match(problemsOf({ ...f, packages: f.packages.filter((p) => p.P !== 'tz') }), /origin tz, which no installed package comes from/);
});

test('adversarial: a new version or a changed licence declaration fails until reviewed', () => {
  const f = fixture();
  assert.match(problemsOf({ ...f, packages: db(record('busybox', '2-r0', 'GPL-2.0-only'), record('mit-lib', '2-r0', 'MIT'), record('tz', '3-r0', 'Public-Domain')) }), /busybox is 2-r0 in the image but the policy reviewed 1-r0/);
  assert.match(problemsOf({ ...f, packages: db(record('busybox', '1-r0', 'GPL-3.0-only'), record('mit-lib', '2-r0', 'MIT'), record('tz', '3-r0', 'Public-Domain')) }), /busybox declares the licence "GPL-3\.0-only"/);
});

test('adversarial: an unknown licence identifier is never covered silently', () => {
  const f = fixture();
  const p = structuredClone(f.policy);
  p.origins.busybox.packages.busybox = 'Some-New-Licence-1.0';
  const packages = db(record('busybox', '1-r0', 'Some-New-Licence-1.0'), record('mit-lib', '2-r0', 'MIT'), record('tz', '3-r0', 'Public-Domain'));
  assert.match(problemsOf({ ...f, policy: p, packages }), /"Some-New-Licence-1\.0" .* is not covered by licenses\/alpine\.json/);
});

test('adversarial: a copyleft licence needs its text, and cannot be covered by `none` or a package notice', () => {
  const f = fixture();
  const p = structuredClone(f.policy);
  p.licences['GPL-2.0-only'] = { none: { justification: 'trust me', evidence: 'notices/pd.txt' } };
  assert.match(problemsOf({ ...f, policy: p }), /GPL-2\.0-only: a copyleft licence cannot be covered by `none`/);
  p.licences['GPL-2.0-only'] = { packageNotice: true, reason: 'x' };
  assert.match(problemsOf({ ...f, policy: p }), /GPL-2\.0-only: a copyleft licence needs its text/);
});

test('adversarial: a text that is missing, empty or altered fails', () => {
  const f = fixture();
  const p = structuredClone(f.policy);
  p.licences['GPL-2.0-only'].text = 'nope.txt';
  assert.match(problemsOf({ ...f, policy: p }), /the licence text nope\.txt is missing or empty/);
  const q = structuredClone(f.policy);
  q.licences['GPL-2.0-only'].sha256 = 'f'.repeat(64);
  assert.match(problemsOf({ ...f, policy: q }), /GPL-2\.0\.txt does not match its recorded SHA-256/);
  const r = structuredClone(f.policy);
  r.origins['mit-lib'].notices[0].sha256 = 'e'.repeat(64);
  assert.match(problemsOf({ ...f, policy: r }), /notices\/mit-lib\/LICENSE does not match its recorded SHA-256/);
});

test('adversarial: a package whose licence names the holder is not complete without a notice that covers that licence: it must be marked unresolved, per licence, with a reason', () => {
  const f = fixture();
  const p = structuredClone(f.policy);
  p.origins['mit-lib'].notices = [];
  assert.match(problemsOf({ ...f, policy: p }), /mit-lib: MIT names the package's copyright holder, but no notice file covers it and it is not marked unresolved/);
  p.origins['mit-lib'].unresolved = { MIT: '' };
  assert.match(problemsOf({ ...f, policy: p }), /the unresolved MIT needs a reason/);
  p.origins['mit-lib'].unresolved = { MIT: 'no copyright holder is published' };
  const result = checkAlpine({ packages: f.packages, policy: p, textsDir: f.dir });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unresolved, ['mit-lib:MIT']);
});

test('adversarial: a notice for one licence does not cover another licence of the same origin (musl-style: MIT notice, BSD-2-Clause code)', () => {
  const f = fixture();
  const p = structuredClone(f.policy);
  p.licences['BSD-2-Clause'] = { packageNotice: true, reason: 'x' };
  p.origins['mit-lib'].packages['mit-utils'] = 'MIT AND BSD-2-Clause';
  const packages = [...f.packages, ...db(record('mit-utils', '2-r0', 'MIT AND BSD-2-Clause', 'mit-lib'))];
  assert.match(problemsOf({ ...f, policy: p, packages }), /mit-lib: BSD-2-Clause names the package's copyright holder, but no notice file covers it/);
  p.origins['mit-lib'].notices.push({ file: 'notices/mit-lib/LICENSE', from: 'x', member: 'x', sha256: sha(Buffer.from('Copyright (c) Someone\nPermission is hereby granted ...')), covers: ['BSD-2-Clause'] });
  assert.equal(problemsOf({ ...f, policy: p, packages }), '');
});

test('adversarial: an origin cannot be both covered and unresolved, a notice cannot claim an identifier its packages do not declare, and an unneeded unresolved mark is refused', () => {
  const f = fixture();
  const p = structuredClone(f.policy);
  p.origins['mit-lib'].unresolved = { MIT: 'x' };
  assert.match(problemsOf({ ...f, policy: p }), /MIT is both covered by a notice and marked unresolved/);
  const q = structuredClone(f.policy);
  q.origins['mit-lib'].notices[0].covers = ['MIT', 'ISC'];
  assert.match(problemsOf({ ...f, policy: q }), /claims to cover ISC, which no package of the origin declares/);
  const r = structuredClone(f.policy);
  r.origins.busybox.unresolved = { 'GPL-2.0-only': 'x' };
  assert.match(problemsOf({ ...f, policy: r }), /GPL-2\.0-only is marked unresolved but no package of the origin declares a licence that needs a notice/);
});

test('adversarial: a changed aports build commit, a licence text that needs another text, and a missing source hash fail', () => {
  const f = fixture();
  const p = structuredClone(f.policy);
  p.origins.busybox.commit = 'def456';
  assert.match(problemsOf({ ...f, policy: p }), /busybox: the installed packages were built from the aports commit abc123 but the policy reviewed def456/);
  const q = structuredClone(f.policy);
  q.licences['GPL-2.0-only'].requires = ['GPL-3.0-only'];
  assert.match(problemsOf({ ...f, policy: q }), /GPL-2\.0-only requires GPL-3\.0-only, which has no text/);
  const r = structuredClone(f.policy);
  r.origins.busybox.source.sha512 = 'nope';
  assert.match(problemsOf({ ...f, policy: r }), /busybox: a source archive has no recorded SHA-512/);
});

test('adversarial: `none` needs a justification and its evidence, and an unmapped copyleft family is still copyleft', () => {
  const f = fixture();
  const q = structuredClone(f.policy);
  q.licences['Public-Domain'].none = { justification: 'x' };
  assert.match(problemsOf({ ...f, policy: q }), /Public-Domain: coverage `none` needs a justification and evidence/);
  const r = structuredClone(f.policy);
  r.licences['Public-Domain'].none.evidence = 'notices/missing.txt';
  assert.match(problemsOf({ ...f, policy: r }), /the evidence file notices\/missing\.txt is missing/);
  const s = structuredClone(f.policy);
  s.licences['GFDL-1.3-only'] = { none: { justification: 'x', evidence: 'notices/pd.txt' } };
  const packages = [...f.packages, ...db(record('doc', '1-r0', 'GFDL-1.3-only'))];
  s.origins.doc = { version: '1-r0', commit: 'abc123', upstream: 'u', apkbuild: 'a', source, packages: { doc: 'GFDL-1.3-only' }, notices: [] };
  assert.match(problemsOf({ ...f, policy: s, packages }), /GFDL-1\.3-only: a copyleft licence cannot be covered by `none`/);
});

test('an apk database with no package, a duplicate package or a record without a licence fails', () => {
  const f = fixture();
  assert.match(problemsOf({ ...f, packages: [] }), /the apk database lists no package/);
  assert.match(problemsOf({ ...f, packages: [...f.packages, ...db(record('tz', '3-r0', 'Public-Domain'))] }), /tz is listed twice/);
  assert.throws(() => parseApkDb('P:x\nV:1\no:x\n'), /no L: field/);
});

test('the files expected in the image are the licence texts in use and the notices of the installed origins, and nothing for removed packages', () => {
  const f = fixture();
  assert.deepEqual(expectedFiles(f), ['ALPINE-NOTICES.md', 'notices/mit-lib/LICENSE', 'texts/GPL-2.0.txt']);
  assert.deepEqual(expectedFiles({ ...f, packages: f.packages.filter((p) => p.P === 'busybox') }), ['ALPINE-NOTICES.md', 'texts/GPL-2.0.txt']);
});

// ---- the reviewed policy -------------------------------------------------------------------------------------------
test('every file the policy names exists and matches its SHA-256, and every origin records its version, recipe and upstream', () => {
  for (const [id, c] of Object.entries(policy.licences)) {
    if (c.text) assert.equal(sha(readFileSync(join(textsDir, c.text))), c.sha256, id);
    if (c.none) assert.ok(existsSync(join(textsDir, c.none.evidence)), `${id}: evidence`);
  }
  for (const [origin, e] of Object.entries(policy.origins)) {
    for (const n of e.notices) assert.equal(sha(readFileSync(join(textsDir, n.file))), n.sha256, `${origin}: ${n.file}`);
    assert.ok(e.version && e.commit && e.apkbuild?.includes(`/v${policy.release}/`) && e.upstream, origin);
    for (const n of e.notices) assert.ok(n.member && n.from && Array.isArray(n.covers), `${origin}: ${n.file} provenance`);
    if (e.source) assert.match(e.source.sha512 ?? '', /^[0-9a-f]{128}$/, `${origin}: the source archive hash`);
  }
});

// ---- the actual image ----------------------------------------------------------------------------------------------
// CHESSPROBE_APK_DB is the package database copied out of the built image (`docker run --rm --entrypoint cat <image>
// /lib/apk/db/installed`) and CHESSPROBE_IMAGE_LICENCE_FILES the list of files under /licenses in it (`find /licenses -type f`).
const apkDb = process.env.CHESSPROBE_APK_DB;
const skip = !apkDb && !process.env.CHESSPROBE_REQUIRE_ALPINE ? 'set CHESSPROBE_APK_DB (and CHESSPROBE_IMAGE_LICENCE_FILES) from a built image' : false;

test('the real package inventory of the built image is fully covered, and the unresolved packages are exactly the known ones', { skip }, () => {
  assert.ok(apkDb && existsSync(apkDb), 'CHESSPROBE_REQUIRE_ALPINE is set, so CHESSPROBE_APK_DB must name the database copied from the image');
  const packages = parseApkDb(readFileSync(apkDb, 'utf8'));
  assert.ok(packages.length > 50, `only ${packages.length} packages in the database`);
  const result = checkAlpine({ packages, policy, textsDir });
  assert.deepEqual(result.problems, []);
  // New unresolved packages must be a visible change to this test, never a quiet one.
  assert.deepEqual(result.unresolved, ['alpine-base:MIT', 'alpine-keys:MIT', 'musl-locales:MIT']);
  for (const id of result.used.keys()) assert.ok(policy.licences[id], id);
  for (const p of packages) assert.ok(policy.origins[p.o]?.packages[p.P], `${p.P} is listed`);
});

test('the notices generated from the real inventory list every package and every expected file', { skip }, () => {
  const out = mkdtempSync(join(tmpdir(), 'alpine-out-'));
  const { files } = buildAlpineNotices({ apkDb, outDir: out });
  const packages = parseApkDb(readFileSync(apkDb, 'utf8'));
  const text = readFileSync(join(out, 'ALPINE-NOTICES.md'), 'utf8');
  for (const p of packages) assert.ok(text.includes(`| ${p.P} | ${p.V} | ${p.L} |`), `${p.P} is missing from ALPINE-NOTICES.md`);
  for (const f of files) assert.ok(existsSync(join(out, f)), `${f} was not written`);
  assert.match(text, /## Not resolved[\s\S]*alpine-base \(MIT\)[\s\S]*alpine-keys \(MIT\)[\s\S]*musl-locales \(MIT\)/);
  assert.match(text, /## Limits[\s\S]*scan of the source of each package, which has not been done/);
  assert.match(text, /that analysis is tracked as issue #1023/);
  assert.match(text, /does not claim that naming a source location satisfies/);
});

test('the /licenses directory of the built image holds every expected file', { skip: skip || (!process.env.CHESSPROBE_IMAGE_LICENCE_FILES ? 'set CHESSPROBE_IMAGE_LICENCE_FILES' : false) }, () => {
  const listed = new Set(readFileSync(process.env.CHESSPROBE_IMAGE_LICENCE_FILES, 'utf8').split('\n').map((l) => l.trim().replace(/^\.?\/?licenses\//, '').replace(/^\//, '')).filter(Boolean));
  const packages = parseApkDb(readFileSync(apkDb, 'utf8'));
  const wanted = [
    'THIRD-PARTY-NOTICES.md', 'ChessProbe-LICENSE.txt', 'LGPL-2.1-hibernate-orm-6.5.3.txt', 'alpine-packages.txt', 'alpine-release.txt', 'java-runtime-release.txt', 'stockfish/Copying.txt', 'stockfish/AUTHORS',
    ...expectedFiles({ packages, policy }).map((f) => `alpine/${f}`),
  ];
  for (const f of wanted) assert.ok(listed.has(f), `${f} is not in the image's /licenses`);
});
