// Collects the corresponding source of the GPL and LGPL components a desktop release contains (#1023) into one folder,
// with a manifest of file names, SHA-256 hashes and origins: the Stockfish source archive of the release tag (made from a
// clone whose commit is checked), Stockfish's AUTHORS and GPL text, its neural-network file (checked against its SHA-256),
// the Eclipse Temurin source tarball of the pinned JDK build (checked against jdk.lock.json), the `-sources.jar` of each
// LGPL Java library the backend archive contains (checked against the SHA-1 Maven Central publishes next to it, which guards
// the transfer, not the choice of version), and git archives, at pinned and checked commits, of the Hibernate repositories,
// of Chromium's FFmpeg (libffmpeg) and of Electron's FFmpeg patches and build arguments. The release workflow uploads
// the folder next to the installers; whoever publishes the release attaches it. Nothing here publishes anything.
//
// Usage: node scripts/release-sources.mjs --out=<folder>
//        node scripts/release-sources.mjs --check-release=<tag>   (after publishing: reads the GitHub release, changes nothing)
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { underLgpl } from '../../licenses/lib/notices.mjs';
import { readJdkLock } from './jdk-lock.mjs';

const root = join(import.meta.dirname, '..');
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function verifySha256(bytes, expected, label) {
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`${label}: SHA-256 is ${actual} but ${expected} was reviewed`);
}

export function renderSources(entries, { version }) {
  return [
    `# Corresponding source of ChessProbe ${version}`,
    '',
    'The source of Stockfish (GPL), the Java runtime (GPL with the Classpath Exception), the LGPL Java libraries and Electron\'s libffmpeg (LGPL). These files are attached to the same GitHub release as the installers (https://github.com/NathanZK/ChessProbe/releases). Each file below has its SHA-256 recorded here and its origin checked by the build that made it.',
    '',
    '| File | SHA-256 | What it is | Origin |',
    '|---|---|---|---|',
    ...entries.map((e) => `| \`${e.file}\` | \`${e.sha256}\` | ${e.what} | ${e.origin} |`),
    '',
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
    if (!underLgpl(e) || (e.profiles && !e.profiles.includes(profile))) continue;
    const { artifact, version } = /^(?<artifact>.+?)-(?<version>\d.*)\.jar$/.exec(file).groups;
    const base = `https://repo1.maven.org/maven2/${e.group.replace(/\./g, '/')}/${artifact}/${version}/${artifact}-${version}-sources.jar`;
    const jar = await fetchBytes(base);
    const sha1 = (await fetchBytes(`${base}.sha1`)).toString().trim().split(/\s/)[0];
    if (createHash('sha1').update(jar).digest('hex') !== sha1) throw new Error(`${artifact}-${version}-sources.jar does not match the SHA-1 Maven Central publishes`);
    put(`${artifact}-${version}-sources.jar`, jar, `the source of ${artifact} ${version} (LGPL), as published next to the jar`, base);
  }

  // What the -sources jars lack (build scripts), and libffmpeg: git archives of pinned commits.
  const gitArchive = (url, ref, expected, name, what, paths = []) => {
    const repo = join(scratch, name);
    run('git', ['init', '--quiet', repo]);
    run('git', ['-C', repo, 'fetch', '--depth', '1', url, ref]);
    const got = run('git', ['-C', repo, 'rev-parse', 'FETCH_HEAD^{commit}']).toString().trim();
    if (got !== expected) throw new Error(`${name}: ${ref} is commit ${got} but ${expected} was reviewed`);
    const file = join(scratch, `${name}.tar.gz`);
    run('git', ['-C', repo, 'archive', '--format=tar.gz', `--prefix=${name}/`, '-o', file, 'FETCH_HEAD', ...paths]);
    put(`${name}.tar.gz`, readFileSync(file), what, `${url} (commit ${got})`);
  };
  for (const a of policy.sourceArchives) {
    gitArchive(`https://github.com/${a.repository}.git`, `refs/tags/${a.tag}`, a.commit, `${a.name}-${a.tag}-source`, `the source of ${a.name} ${a.tag} (LGPL), with its build scripts`);
  }
  const ff = policy.runtimeComponents.find((c) => c.name.startsWith('libffmpeg'));
  gitArchive('https://chromium.googlesource.com/chromium/third_party/ffmpeg.git', ff.commit, ff.commit, `FFmpeg-${ff.commit.slice(0, 12)}-source`, "the source of Electron's libffmpeg (LGPL), Chromium's copy of FFmpeg, unpatched");
  gitArchive('https://github.com/electron/electron.git', `refs/tags/v${ff.electron}`, ff.electronCommit, `electron-v${ff.electron}-ffmpeg-patches`, 'the patches and build arguments Electron applies to that FFmpeg', ['patches/ffmpeg', 'build/args/ffmpeg.gn']);
  return entries;
}

/** What a published release lacks: a file SOURCES.json lists, attached with that SHA-256, and the sources of every LGPL part. */
export function releaseProblems({ sources, assets, policy, profile = 'desktop' }) {
  const attached = new Map(assets.map((a) => [a.name, a.digest]));
  const problems = sources.filter((s) => attached.get(s.file) !== `sha256:${s.sha256}`)
    .map((s) => `${s.file}: ${attached.has(s.file) ? `attached with ${attached.get(s.file)}, not sha256:${s.sha256}` : 'not attached to the release'}`);
  const ff = policy.runtimeComponents.find((c) => c.name.startsWith('libffmpeg'));
  const expected = [
    ...Object.entries(policy.jars).filter(([, e]) => underLgpl(e) && (!e.profiles || e.profiles.includes(profile))).map(([file]) => file.replace(/\.jar$/, '-sources.jar')),
    ...policy.sourceArchives.map((a) => `${a.name}-${a.tag}-source.tar.gz`),
    `FFmpeg-${ff.commit.slice(0, 12)}-source.tar.gz`, `electron-v${ff.electron}-ffmpeg-patches.tar.gz`,
  ];
  return [...problems, ...expected.filter((f) => !sources.some((s) => s.file === f)).map((f) => `${f}: SOURCES.json does not list it`)];
}

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
if (process.argv[1] === import.meta.filename && arg('check-release')) {
  const gh = (...args) => JSON.parse(execFileSync('gh', ['release', ...args, '--repo', 'NathanZK/ChessProbe'], { encoding: 'utf8' }));
  const sources = gh('download', arg('check-release'), '--pattern', 'SOURCES.json', '--output', '-');
  const { assets } = gh('view', arg('check-release'), '--json', 'assets');
  const problems = releaseProblems({ sources, assets, policy: JSON.parse(readFileSync(join(root, '..', 'licenses', 'policy.json'), 'utf8')) });
  for (const problem of problems) console.error(problem);
  console.log(`release-sources: ${arg('check-release')}: ${sources.length} listed files, ${problems.length} problem(s)`);
  process.exitCode = problems.length ? 1 : 0;
} else if (process.argv[1] === import.meta.filename) {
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
    writeFileSync(join(out, 'SOURCES.md'), renderSources(entries, { version }));
    writeFileSync(join(out, 'SOURCES.json'), `${JSON.stringify(entries, null, 2)}\n`);
    console.log(`release-sources: ${entries.length} files in ${out}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
