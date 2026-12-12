#!/usr/bin/env node
// Writes the Alpine package notices of the Docker image (#1018): ALPINE-NOTICES.md, the licence texts in use and the
// upstream notice files of the installed packages, from the image's own apk database. Fails on anything not covered.
//
// Usage: node licenses/build-alpine-notices.mjs --apk-db=<installed> --out=<dir>
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAlpine, expectedFiles, parseApkDb, renderAlpineNotices } from './lib/alpine.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function buildAlpineNotices({ apkDb, outDir, policy = JSON.parse(readFileSync(join(root, 'licenses', 'alpine.json'), 'utf8')), textsDir = join(root, 'licenses', 'texts', 'alpine') }) {
  const packages = parseApkDb(readFileSync(apkDb, 'utf8'));
  const result = checkAlpine({ packages, policy, textsDir });
  if (result.problems.length > 0) throw new Error(`the Alpine notices are not complete:\n- ${result.problems.join('\n- ')}`);
  const aportsCommits = Object.fromEntries(packages.map((p) => [p.o, p.c]));
  const files = expectedFiles({ packages, policy });
  for (const rel of files) {
    if (rel === 'ALPINE-NOTICES.md') continue;
    const target = join(outDir, rel);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(textsDir, rel.replace(/^texts\//, '')), target);
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'ALPINE-NOTICES.md'), `${renderAlpineNotices({ packages, policy, result, aportsCommits })}\n`);
  return { files, result };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  if (!arg('apk-db') || !arg('out')) {
    console.error('usage: node licenses/build-alpine-notices.mjs --apk-db=<installed> --out=<dir>');
    process.exit(2);
  }
  const { files, result } = buildAlpineNotices({ apkDb: resolve(arg('apk-db')), outDir: resolve(arg('out')) });
  console.log(`wrote ${files.length} files to ${arg('out')}; unresolved origins: ${result.unresolved.join(', ') || 'none'}`);
}
