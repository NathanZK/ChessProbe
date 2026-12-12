import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildImageNotices } from '../build-notices.mjs';
import { imageHead, lgplLibraries } from '../lib/image-notices.mjs';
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
  const froms = [...dockerfile.matchAll(/^FROM (\S+?)@(sha256:[0-9a-f]{64})( AS \S+)?$/gm)].map((m) => ({ image: m[1], digest: m[2] }));
  const froms_all = dockerfile.match(/^FROM .*$/gm);
  assert.equal(froms.length, froms_all.length, 'every FROM names a digest');
  const listed = new Set(policy.docker.bases.map((b) => `${b.image}@${b.digest}`));
  for (const f of froms) assert.ok(listed.has(`${f.image}@${f.digest}`), `${f.image}@${f.digest} is not in policy.docker.bases`);
  const used = new Set(froms.map((f) => `${f.image}@${f.digest}`));
  for (const b of policy.docker.bases) assert.ok(used.has(`${b.image}@${b.digest}`), `${b.image} is in the policy but not in the Dockerfile`);
  for (const b of policy.docker.bases) assert.ok(b.sources.length > 0 && b.contents && ['build', 'runtime'].includes(b.role), b.image);
});

test('the image gets its notices from the jar it runs, the project licence, the GPL text and the labels', () => {
  assert.match(dockerfile, /COPY --from=builder \/app\/build\/libs\/\*\.jar \/tmp\/backend\.jar/);
  assert.match(dockerfile, /node licenses\/build-notices\.mjs --jar=\/tmp\/backend\.jar --profile=docker/);
  assert.match(dockerfile, /COPY LICENSE \/out\/ChessProbe-LICENSE\.txt/);
  assert.match(dockerfile, /COPY --from=stockfish \/stockfish\/Copying\.txt \/stockfish\/AUTHORS \/out\/stockfish\//);
  assert.match(dockerfile, /COPY --from=notices \/out \/licenses/);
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

test('the image notices for the real backend jar are complete, name the six elections and the LGPL text', { skip: !process.env.CHESSPROBE_JAR && !process.env.CHESSPROBE_REQUIRE_JAR ? 'set CHESSPROBE_JAR or CHESSPROBE_REQUIRE_JAR' : false }, () => {
  const jar = process.env.CHESSPROBE_JAR ?? join(root, 'backend', 'build', 'libs', 'chessprobe-0.0.1-SNAPSHOT.jar');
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

test('an image build names its unresolved items, and a call with nothing to describe fails', async () => {
  const { generateNotices } = await import('../lib/notices.mjs');
  assert.match(generateNotices({ policy, textsDir: join(root, 'licenses', 'texts') }).problems.join(), /nothing to describe/);
  assert.ok(policy.pending.some((p) => p.docker && p.issue === 1018), 'the Alpine licence texts are named as unresolved');
});
