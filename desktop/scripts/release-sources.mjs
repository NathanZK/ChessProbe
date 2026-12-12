// Collects the corresponding source of the GPL and LGPL components a desktop release contains (#1023) into one folder,
// with a manifest of file names, SHA-256 hashes and origins: the Stockfish source archive of the release tag (made from a
// clone whose commit is checked), Stockfish's AUTHORS and GPL text, its neural-network file (checked against its SHA-256),
// the Eclipse Temurin source tarball of the pinned JDK build (checked against jdk.lock.json) and the `-sources.jar` of each
// LGPL Java library the backend archive contains (checked against the SHA-1 Maven Central publishes next to it, which guards
// the transfer, not the choice of version). libffmpeg's source is
// only pointed to (a Chromium revision plus Electron's patches, which have no published hash). The release workflow uploads
// the folder next to the installers; nothing here publishes anything.
//
// Usage: node scripts/release-sources.mjs --out=<folder>
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readJdkLock } from './jdk-lock.mjs';

const root = join(import.meta.dirname, '..');
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function verifySha256(bytes, expected, label) {
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`${label}: SHA-256 is ${actual} but ${expected} was reviewed`);
}

export function renderSources(entries, { version, pointers = [] }) {
  return [
    `# Corresponding source of ChessProbe ${version}`,
    '',
    'The source this folder collects: Stockfish (GPL), the Java runtime (GPL with the Classpath Exception) and the LGPL Java libraries. Each file below is in this folder; its SHA-256 is recorded here and its origin was checked by the build that made it. Source that is only pointed to, not collected, is listed after the table. Whether providing these satisfies the source obligations of the licences is a legal question that has not been settled (issue #1023).',
    '',
    '| File | SHA-256 | What it is | Origin |',
    '|---|---|---|---|',
    ...entries.map((e) => `| \`${e.file}\` | \`${e.sha256}\` | ${e.what} | ${e.origin} |`),
    '',
    ...(pointers.length ? ['Only pointed to, not collected:', '', ...pointers.map((p) => `- ${p}`), ''] : []),
  ].join('\n');
}

/**
 * `fetchBytes(url)` and `run(command, args, options)` are injected so the checks can be tested without the network.
 * Returns the manifest entries; throws, leaving nothing to publish, on any mismatch.
 */
export async function collectSources({ out, lock, jdk, policy, fetchBytes, run, scratch, profile = 'desktop' }) {
  mkdirSync(out, { recursive: true });
  const entries = [];
  const put = (file, bytes, what, origin) => {
    writeFileSync(join(out, file), bytes);
    entries.push({ file, sha256: sha256(bytes), what, origin });
  };

  const sf = policy.stockfish;
  if (sf.tag !== lock.tag) throw new Error(`licenses/policy.json describes Stockfish ${sf.tag} but engine.lock.json pins ${lock.tag}`);
  const clone = join(scratch, 'stockfish');
  run('git', ['clone', '--depth', '1', '--branch', lock.tag, `https://github.com/${lock.repository}.git`, clone]);
  const commit = run('git', ['-C', clone, 'rev-parse', 'HEAD']).toString().trim();
  if (commit !== sf.commit) throw new Error(`Stockfish ${lock.tag} is commit ${commit} but ${sf.commit} was reviewed`);
  const archive = join(scratch, `Stockfish-${lock.tag}-source.tar.gz`);
  run('git', ['-C', clone, 'archive', '--format=tar.gz', `--prefix=Stockfish-${lock.tag}/`, '-o', archive, 'HEAD']);
  const archiveBytes = readFileSync(archive);
  put(`Stockfish-${lock.tag}-source.tar.gz`, archiveBytes, `the source of Stockfish ${lock.version}, made with git archive from the tag`, `https://github.com/${lock.repository}/tree/${lock.tag} (commit ${commit})`);
  for (const [file, what] of [['Copying.txt', 'the GNU General Public License, version 3, of Stockfish'], ['AUTHORS', 'the authors of Stockfish']]) {
    const bytes = readFileSync(join(clone, file));
    if (file === 'AUTHORS') verifySha256(bytes, sf.authors.sha256, `AUTHORS of ${lock.tag} (the copy shipped in the desktop package)`);
    put(`Stockfish-${file}`, bytes, what, `${file} of the tag ${lock.tag}`);
  }
  const net = await fetchBytes(sf.network.urls[0]);
  verifySha256(net, sf.network.sha256, `the network file ${sf.network.name}`);
  put(sf.network.name, net, 'the neural-network file the Stockfish binaries embed (not part of the source archive)', sf.network.urls.join(' and '));

  const jdkBytes = await fetchBytes(jdk.source.url);
  verifySha256(jdkBytes, jdk.source.sha256, `the Temurin source tarball of ${jdk.build}`);
  put(jdk.source.url.split('/').pop(), jdkBytes, `the source of Eclipse Temurin ${jdk.build}, the JDK the Java runtime is built from`, jdk.source.url);

  // The LGPL Java libraries of the backend archive: the sources jar next to each jar on Maven Central, against its SHA-1.
  for (const [file, e] of Object.entries(policy.jars)) {
    if (!/^LGPL-2\.1/.test(e.spdx) || (e.profiles && !e.profiles.includes(profile))) continue;
    const { artifact, version } = /^(?<artifact>.+?)-(?<version>\d.*)\.jar$/.exec(file).groups;
    const base = `https://repo1.maven.org/maven2/${e.group.replace(/\./g, '/')}/${artifact}/${version}/${artifact}-${version}-sources.jar`;
    const jar = await fetchBytes(base);
    const sha1 = (await fetchBytes(`${base}.sha1`)).toString().trim().split(/\s/)[0];
    if (createHash('sha1').update(jar).digest('hex') !== sha1) throw new Error(`${artifact}-${version}-sources.jar does not match the SHA-1 Maven Central publishes`);
    put(`${artifact}-${version}-sources.jar`, jar, `the source of ${artifact} ${version} (LGPL), as published next to the jar`, base);
  }
  return entries;
}

/** What is pointed to rather than collected: the sources of the runtime components that have no published hash. */
export const pointersOf = (policy) => (policy.runtimeComponents ?? []).filter((c) => c.profiles?.includes('desktop') && c.standard).map((c) => `${c.name}: ${c.source}`);

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
if (process.argv[1] === import.meta.filename) {
  const out = resolve(arg('out') ?? '');
  if (!arg('out')) {
    console.error('usage: node scripts/release-sources.mjs --out=<folder>');
    process.exit(2);
  }
  const scratch = mkdtempSync(join(tmpdir(), 'release-sources-'));
  try {
    const fetchBytes = async (url) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    };
    const run = (command, args) => execFileSync(command, args, { encoding: 'buffer', stdio: ['ignore', 'pipe', 'inherit'] });
    const policy = JSON.parse(readFileSync(join(root, '..', 'licenses', 'policy.json'), 'utf8'));
    const entries = await collectSources({
      out,
      lock: JSON.parse(readFileSync(join(root, 'engine.lock.json'), 'utf8')),
      jdk: readJdkLock(root),
      policy,
      fetchBytes,
      run,
      scratch,
    });
    const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    writeFileSync(join(out, 'SOURCES.md'), renderSources(entries, { version, pointers: pointersOf(policy) }));
    writeFileSync(join(out, 'SOURCES.json'), `${JSON.stringify(entries, null, 2)}\n`);
    console.log(`release-sources: ${entries.length} files in ${out}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
