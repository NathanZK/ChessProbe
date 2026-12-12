import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { collectSources, pointersOf, renderSources, sha256, verifySha256 } from './release-sources.mjs';

const lock = { repository: 'official-stockfish/Stockfish', tag: 'sf_19', version: '19' };
const net = Buffer.from('network');
const jdkTar = Buffer.from('jdk sources');
const lgplJar = Buffer.from('hibernate sources');
const authors = Buffer.from('authors');
const policy = { jars: { 'hib-core-6.5.3.Final.jar': { group: 'org.hibernate.orm', spdx: 'LGPL-2.1-or-later' }, 'sqlite-jdbc-3.49.1.0.jar': { group: 'org.xerial', spdx: 'Apache-2.0' }, 'docker-only-1.0.jar': { group: 'org.x', spdx: 'LGPL-2.1-or-later', profiles: ['docker'] } }, runtimeComponents: [{ name: 'libffmpeg', standard: 'LGPL-2.1', source: 'https://example.org/ffmpeg', profiles: ['desktop'] }], stockfish: { tag: 'sf_19', commit: 'c'.repeat(40), authors: { sha256: sha256(authors) }, network: { name: 'nn-x.nnue', sha256: sha256(net), urls: ['https://example.org/nn-x.nnue'] } } };
const jdk = { build: '21.0.11+10', source: { url: 'https://example.org/OpenJDK21U-jdk-sources_21.0.11_10.tar.gz', sha256: sha256(jdkTar) } };

/** A fake git: clone makes the files, rev-parse gives `commit`, archive writes a file. */
const fakeRun = (commit) => (command, args) => {
  assert.equal(command, 'git');
  if (args[0] === 'clone') { const dir = args.at(-1); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'Copying.txt'), 'GPL'); writeFileSync(join(dir, 'AUTHORS'), authors); return Buffer.alloc(0); }
  if (args.includes('rev-parse')) return Buffer.from(`${commit}\n`);
  if (args.includes('archive')) { writeFileSync(args[args.indexOf('-o') + 1], 'tar'); return Buffer.alloc(0); }
  throw new Error(`unexpected git ${args.join(' ')}`);
};
const hib = 'https://repo1.maven.org/maven2/org/hibernate/orm/hib-core/6.5.3.Final/hib-core-6.5.3.Final-sources.jar';
const fetches = (map) => async (url) => ({ [hib]: lgplJar, [`${hib}.sha1`]: Buffer.from(createHash('sha1').update(lgplJar).digest('hex')), ...map })[url] ?? assert.fail(`unexpected fetch ${url}`);
const fresh = () => ({ out: join(mkdtempSync(join(tmpdir(), 'src-out-')), 'out'), scratch: mkdtempSync(join(tmpdir(), 'src-scratch-')) });

test('the sources of the pinned releases are collected with their hashes and origins', async () => {
  const dirs = fresh();
  const entries = await collectSources({ ...dirs, lock, jdk, policy, run: fakeRun(policy.stockfish.commit), fetchBytes: fetches({ [policy.stockfish.network.urls[0]]: net, [jdk.source.url]: jdkTar }) });
  assert.deepEqual(entries.map((e) => e.file), ['Stockfish-sf_19-source.tar.gz', 'Stockfish-Copying.txt', 'Stockfish-AUTHORS', 'nn-x.nnue', 'OpenJDK21U-jdk-sources_21.0.11_10.tar.gz', 'hib-core-6.5.3.Final-sources.jar']);
  for (const e of entries) assert.equal(sha256(readFileSync(join(dirs.out, e.file))), e.sha256);
  const md = renderSources(entries, { version: '0.1.0', pointers: pointersOf(policy) });
  assert.match(md, /Only pointed to, not collected:[\s\S]*libffmpeg: https:\/\/example\.org\/ffmpeg/);
  assert.match(md, /Corresponding source of ChessProbe 0\.1\.0/);
  assert.match(md, /legal question that has not been settled \(issue #1023\)/);
  for (const e of entries) assert.ok(md.includes(e.sha256));
});

test('adversarial: a different Stockfish commit, a tampered network file or JDK tarball, or a policy for another tag fails', async () => {
  const ok = fetches({ [policy.stockfish.network.urls[0]]: net, [jdk.source.url]: jdkTar });
  await assert.rejects(collectSources({ ...fresh(), lock, jdk, policy, run: fakeRun('d'.repeat(40)), fetchBytes: ok }), /was reviewed/);
  await assert.rejects(collectSources({ ...fresh(), lock, jdk, policy, run: fakeRun(policy.stockfish.commit), fetchBytes: fetches({ [policy.stockfish.network.urls[0]]: Buffer.from('other'), [jdk.source.url]: jdkTar }) }), /the network file nn-x\.nnue: SHA-256/);
  await assert.rejects(collectSources({ ...fresh(), lock, jdk, policy, run: fakeRun(policy.stockfish.commit), fetchBytes: fetches({ [policy.stockfish.network.urls[0]]: net, [jdk.source.url]: Buffer.from('other') }) }), /Temurin source tarball of 21\.0\.11\+10: SHA-256/);
  await assert.rejects(collectSources({ ...fresh(), lock: { ...lock, tag: 'sf_20' }, jdk, policy, run: fakeRun(policy.stockfish.commit), fetchBytes: ok }), /describes Stockfish sf_19 but engine\.lock\.json pins sf_20/);
});

test('adversarial: a sources jar that does not match the SHA-1 Maven Central publishes fails, and only the LGPL libraries of the profile are collected', async () => {
  const bad = fetches({ [policy.stockfish.network.urls[0]]: net, [jdk.source.url]: jdkTar, [`${hib}.sha1`]: Buffer.from('0'.repeat(40)) });
  await assert.rejects(collectSources({ ...fresh(), lock, jdk, policy, run: fakeRun(policy.stockfish.commit), fetchBytes: bad }), /does not match the SHA-1 Maven Central publishes/);
  const dirs = fresh();
  const entries = await collectSources({ ...dirs, lock, jdk, policy, run: fakeRun(policy.stockfish.commit), fetchBytes: fetches({ [policy.stockfish.network.urls[0]]: net, [jdk.source.url]: jdkTar }) });
  assert.deepEqual(entries.map((e) => e.file).filter((f) => f.endsWith('-sources.jar')), ['hib-core-6.5.3.Final-sources.jar'], 'not the Apache-2.0 jar and not the jar of another profile');
  await assert.rejects(collectSources({ ...fresh(), lock, jdk, policy: { ...policy, stockfish: { ...policy.stockfish, authors: { sha256: 'f'.repeat(64) } } }, run: fakeRun(policy.stockfish.commit), fetchBytes: fetches({ [policy.stockfish.network.urls[0]]: net, [jdk.source.url]: jdkTar }) }), /AUTHORS of sf_19/);
});

test('verifySha256 names what failed', () => {
  assert.throws(() => verifySha256(Buffer.from('a'), 'f'.repeat(64), 'thing'), /thing: SHA-256 is/);
  assert.doesNotThrow(() => verifySha256(Buffer.from('a'), sha256(Buffer.from('a')), 'thing'));
});
