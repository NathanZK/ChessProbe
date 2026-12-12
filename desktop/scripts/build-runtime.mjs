// Builds the trimmed Java runtime the packaged app ships, into build/stage/runtime, with the JDK at JAVA_HOME.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { checkJdk, jlinkReleaseArgs, readJdkLock } from './jdk-lock.mjs';

const MODULES =
  'java.base,java.sql,java.naming,java.management,java.instrument,java.xml,java.logging,java.security.jgss,' +
  'java.net.http,java.desktop,jdk.unsupported,jdk.crypto.ec,jdk.management,java.compiler,java.rmi,java.scripting,' +
  'java.transaction.xa,java.prefs,jdk.charsets,jdk.zipfs';

function fail(message) {
  console.error(`build-runtime: ${message}`);
  process.exit(1);
}

const javaHome = process.env.JAVA_HOME;
if (!javaHome) fail('JAVA_HOME is not set. Point it at a JDK 21 or newer.');
const jlink = join(javaHome, 'bin', process.platform === 'win32' ? 'jlink.exe' : 'jlink');
if (!existsSync(jlink)) fail(`no jlink under JAVA_HOME (${javaHome}). It must be a full JDK 21 or newer, not a JRE.`);
const version = execFileSync(jlink, ['--version'], { encoding: 'utf8' }).trim();
if (!(Number.parseInt(version, 10) >= 21)) fail(`jlink ${version} is too old. JAVA_HOME must be JDK 21 or newer.`);

// The release runtime is built from the pinned Temurin build (jdk.lock.json), so the notices can name it and its source.
// A developer machine may use another JDK 21 or newer by setting CHESSPROBE_ALLOW_OTHER_JDK=1; such a runtime is not a release.
const releaseFile = join(javaHome, 'release');
const problems = existsSync(releaseFile) ? checkJdk(readFileSync(releaseFile, 'utf8'), readJdkLock(join(import.meta.dirname, '..'))) : ['the JDK has no release file'];
if (problems.length > 0) {
  if (process.env.CHESSPROBE_ALLOW_OTHER_JDK === '1') console.warn(`build-runtime: not the pinned JDK (${problems.join('; ')}); this runtime must not be released.`);
  else fail(`${problems.join('; ')}. Use the pinned JDK (see jdk.lock.json) or, for a local build that will not be released, set CHESSPROBE_ALLOW_OTHER_JDK=1.`);
}

const extra = process.env.CHESSPROBE_JLINK_EXTRA_MODULES;
const output = join(import.meta.dirname, '..', 'build', 'stage', 'runtime');
rmSync(output, { recursive: true, force: true }); // jlink refuses to write into an existing directory
execFileSync(
  jlink,
  ['--add-modules', extra ? `${MODULES},${extra}` : MODULES, ...jlinkReleaseArgs(javaHome), '--strip-debug', '--no-header-files', '--no-man-pages', '--compress', 'zip-6', '--output', output],
  { stdio: 'inherit' },
);
console.log(`build-runtime: Java ${version} runtime written to ${output}`);
