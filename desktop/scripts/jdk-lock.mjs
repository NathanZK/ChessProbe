// The JDK that builds the shipped Java runtime is pinned in jdk.lock.json to an exact Eclipse Temurin build, so the
// notices can name the build and the source it was made from (#1023). `checkJdk` compares a JDK's `release` file with it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const readJdkLock = (root) => JSON.parse(readFileSync(join(root, 'jdk.lock.json'), 'utf8'));

/** The KEY="value" pairs of a JDK `release` file. */
export function parseRelease(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** The jlink arguments that keep the JDK's own release keys (IMPLEMENTOR_VERSION and others) in the runtime's release file: jlink writes only JAVA_VERSION and MODULES otherwise. */
export const jlinkReleaseArgs = (javaHome) => ['--release-info', join(javaHome, 'release')];

/** Problems, or none when the JDK described by its release file is the pinned build (a Temurin build `21.0.11+10` reports `Temurin-21.0.11+10`). */
export function checkJdk(releaseText, lock) {
  const { IMPLEMENTOR_VERSION: implementor } = parseRelease(releaseText);
  return implementor === `Temurin-${lock.build}` ? [] : [`the JDK is ${implementor ?? 'of unknown build'} but jdk.lock.json pins Temurin-${lock.build}`];
}

/** A line for the top of the notices when the staged runtime is not the pinned build, or '' when it is. */
export function unpinnedNotice(releaseText, lock) {
  const problems = checkJdk(releaseText, lock);
  return problems.length === 0 ? '' : `**Not a release build:** the Java runtime of this package was built with another JDK (${problems.join('; ')}); this package must not be distributed.\n\n`;
}

/** The placeholders of the notices head, from the lock. */
export const jdkPlaceholders = (lock) => ({
  '{{JAVA_BUILD}}': lock.build,
  '{{JAVA_SOURCE_URL}}': lock.source.url,
  '{{JAVA_SOURCE_SHA256}}': lock.source.sha256,
  '{{JAVA_SOURCE_TAG}}': encodeURIComponent(lock.source.tag),
});
