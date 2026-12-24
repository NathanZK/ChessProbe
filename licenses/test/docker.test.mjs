import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildImageNotices } from '../build-notices.mjs';
import { imageHead, lgplLibraries } from '../lib/image-notices.mjs';
import { readZip } from '../lib/zip.mjs';
import { NON_AFFILIATION } from '../lib/statements.mjs';

const root = join(import.meta.dirname, '..', '..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const policy = JSON.parse(read('licenses/policy.json'));
const dockerfile = read('backend/Dockerfile');
const arg = (name) => new RegExp(`^ARG ${name}=(\\S+)$`, 'm').exec(dockerfile)?.[1];

test('the Dockerfile builds the Stockfish release the policy reviewed, and checks the commit and the network file', () => {
  assert.equal(arg('STOCKFISH_TAG'), policy.stockfish.tag);
  assert.equal(arg('STOCKFISH_COMMIT'), policy.stockfish.commit);
  assert.equal(arg('STOCKFISH_NET_SHA256'), policy.stockfish.network.sha256);
  assert.match(dockerfile, /git rev-parse HEAD\)" = "\$STOCKFISH_COMMIT"/);
  assert.match(dockerfile, /sha256sum -c -/);
  assert.match(dockerfile, /grep -q uciok/, 'the build itself runs the engine once');
});

test('the Stockfish package of a floating Alpine repository is not used', () => {
  assert.equal(/apk add[^\n]*stockfish/.test(dockerfile), false);
  assert.equal(/alpine\/edge|\/testing/.test(dockerfile), false);
});

test('every base image of the Dockerfile is pinned by digest and mapped to its upstream source in the policy', () => {
  const stages = new Set([...dockerfile.matchAll(/^FROM \S+ AS (\S+)$/gm)].map((m) => m[1]));
  const fromLines = dockerfile.match(/^FROM .*$/gm);
  const froms = [...dockerfile.matchAll(/^FROM (\S+)( AS \S+)?$/gm)].map((m) => m[1]);
  assert.equal(froms.length, fromLines.length, 'every FROM line is `FROM image[ AS stage]`, so none escapes the digest check');
  const external = froms.filter((f) => !stages.has(f));
  const pinned = external.map((f) => /^(\S+?)@(sha256:[0-9a-f]{64})$/.exec(f) ?? assert.fail(`${f} is not pinned by digest`));
  const used = new Set(pinned.map((m) => `${m[1]}@${m[2]}`));
  const listed = new Set(policy.docker.bases.map((b) => `${b.image}@${b.digest}`));
  for (const u of used) assert.ok(listed.has(u), `${u} is not in policy.docker.bases`);
  for (const l of listed) assert.ok(used.has(l), `${l} is in the policy but not in the Dockerfile`);
  for (const b of policy.docker.bases) assert.ok(b.sources.length > 0 && b.contents && ['build', 'runtime'].includes(b.role), b.image);
});

test('the image gets its notices from the jar it runs, the project licence, the GPL text and the labels', () => {
  assert.match(dockerfile, /COPY --from=builder \/app\/build\/libs\/\*\.jar \/tmp\/backend\.jar/);
  assert.match(dockerfile, /node licenses\/build-notices\.mjs --jar=\/tmp\/backend\.jar --profile=docker/);
  assert.match(dockerfile, /COPY LICENSE \/out\/ChessProbe-LICENSE\.txt/);
  assert.match(dockerfile, /COPY --from=stockfish \/stockfish\/Copying\.txt \/stockfish\/AUTHORS \/out\/stockfish\//);
  assert.match(dockerfile, /COPY --from=notices \/out \/licenses/);
  assert.match(dockerfile, /COPY --from=runtime \/lib\/apk\/db\/installed \/tmp\/installed/, 'the Alpine notices come from the runtime stage\'s own package database');
  assert.match(dockerfile, /node licenses\/build-alpine-notices\.mjs --apk-db=\/tmp\/installed --out=\/out\/alpine/);
  assert.match(dockerfile, /^FROM runtime$/m, 'the final image is the runtime stage the notices were generated from');
  for (const label of ['org.opencontainers.image.source', 'org.opencontainers.image.revision', 'org.opencontainers.image.documentation']) assert.ok(dockerfile.includes(label), label);
});

test('the build context is the repository root and carries only what the build uses', () => {
  const ignore = read('backend/Dockerfile.dockerignore').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  assert.equal(ignore[0], '*');
  for (const kept of ['!backend/', '!licenses/', '!LICENSE']) assert.ok(ignore.includes(kept), kept);
  for (const dropped of ['backend/build/', 'backend/.gradle/', 'licenses/test/']) assert.ok(ignore.includes(dropped), dropped);
  assert.match(read('docker-compose.yml'), /build:\n\s+context: \.\n\s+dockerfile: backend\/Dockerfile/);
});

test('the image head states the engine, the network file, the base images and the statements from the policy', () => {
  const head = imageHead(policy);
  assert.ok(head.includes(NON_AFFILIATION));
  assert.ok(head.includes(policy.stockfish.commit) && head.includes(policy.stockfish.network.name) && head.includes(policy.stockfish.network.sha256));
  for (const b of policy.docker.bases) assert.ok(head.includes(b.digest), b.image);
  assert.match(head, /stockfish\/Copying\.txt/);
  assert.match(head, /alpine-packages\.txt/);
});

test('the image notices for the real backend jar are complete, name the six elections and the LGPL text', { skip: !process.env.CHESSPROBE_JAR && !process.env.CHESSPROBE_REQUIRE_JAR ? 'set CHESSPROBE_JAR or CHESSPROBE_REQUIRE_JAR' : false }, (t) => {
  const libs = join(root, 'backend', 'build', 'libs');
  const jar = process.env.CHESSPROBE_JAR ?? join(libs, readdirSync(libs).find((f) => f.endsWith('.jar') && !f.endsWith('-plain.jar')));
  // The desktop branch builds its backend jar with the SQLite driver; that jar is not the one the Docker image runs.
  if (readZip(readFileSync(jar)).has('BOOT-INF/lib/sqlite-jdbc-3.49.1.0.jar')) return t.skip('this backend jar has the desktop-only SQLite driver, so it is not the Docker image\'s jar');
  const text = buildImageNotices({ jar });
  assert.match(text, /inside `\/app\/app\.jar`/);
  assert.match(text, /GNU LESSER GENERAL PUBLIC LICENSE\n\s+Version 2\.1/);
  assert.ok(text.includes('### hibernate-core 6.5.3.Final'));
  assert.equal(text.includes('sqlite-jdbc'), false, 'the SQLite driver is desktop only');
  assert.equal(text.includes('Copyright (c) 2026 ChessProbe contributors'), false);
});

test('the image head names every LGPL library the image ships and gives the replacement procedure', () => {
  const head = imageHead(policy);
  const libs = lgplLibraries(policy);
  assert.deepEqual(libs.map((l) => l.artifact).sort(), ['hibernate-commons-annotations', 'hibernate-core']);
  for (const l of libs) assert.ok(head.includes(`\`${l.artifact}\` ${l.version}`), l.artifact);
  assert.match(head, /stored uncompressed/);
  assert.match(head, /zip -0 app\.jar BOOT-INF\/lib\/hibernate-core-6\.5\.3\.Final\.jar/);
  assert.equal(head.includes('hibernate-community-dialects'), false, 'the community dialects are desktop only');
});

test('the publish job pushes nothing until the image carries the source of every LGPL library it ships', () => {
  const ci = read('.github/workflows/ci.yml');
  const publish = ci.slice(ci.indexOf('\n  publish:'), ci.indexOf('\n  workflow-tests:'));
  const guard = publish.indexOf('- name: Require the LGPL sources in the image');
  assert.ok(guard > 0 && guard < publish.indexOf('docker push'), 'the check must run before the push');
  const step = publish.slice(guard, publish.indexOf('- name:', guard + 1));
  assert.match(step, /set -eo pipefail[\s\S]*-s "\/licenses\/sources\/\$file" \|\| \{[^\n]*exit 1; \}/);
  const expected = lgplLibraries(policy).flatMap((l) => [`${l.artifact}-${l.version}-sources.jar`, `${l.tree.split('/')[4]}-${l.tree.split('/').pop()}-source.tar.gz`]);
  assert.deepEqual(/for file in (.+); do/.exec(step)[1].split(' ').sort(), expected.sort());
});

test('an image build names its unresolved items, and a call with nothing to describe fails', async () => {
  const { generateNotices } = await import('../lib/notices.mjs');
  assert.match(generateNotices({ policy, textsDir: join(root, 'licenses', 'texts') }).problems.join(), /nothing to describe/);
  assert.ok(policy.pending.some((p) => p.docker && p.issue === 1018), 'the Alpine licence texts are named as unresolved');
});
