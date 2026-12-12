#!/usr/bin/env node
// Writes the third-party notices of the Docker image (#1018) from the backend jar the image runs and the reviewed
// licenses/policy.json: the hand-written head (licenses/lib/image-notices.mjs) and the generated Java libraries.
// Fails when the jar contains something the policy does not account for.
//
// Usage: node licenses/build-notices.mjs --jar=app.jar --out=THIRD-PARTY-NOTICES.md [--profile=docker]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageHead } from './lib/image-notices.mjs';
import { generateNotices } from './lib/notices.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function buildImageNotices({ jar, profile = 'docker', policy = JSON.parse(readFileSync(join(root, 'licenses', 'policy.json'), 'utf8')), textsDir = join(root, 'licenses', 'texts') }) {
  const { text, problems } = generateNotices({ backendJar: jar, policy, textsDir, profile, archiveName: '/app/app.jar' });
  if (problems.length > 0) throw new Error(`the third-party notices are not complete:\n- ${problems.join('\n- ')}`);
  return `${imageHead(policy)}\n${text}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  if (!arg('jar') || !arg('out')) {
    console.error('usage: node licenses/build-notices.mjs --jar=<backend jar> --out=<file> [--profile=docker]');
    process.exit(2);
  }
  const text = buildImageNotices({ jar: resolve(arg('jar')), profile: arg('profile') ?? 'docker' });
  mkdirSync(dirname(resolve(arg('out'))), { recursive: true });
  writeFileSync(resolve(arg('out')), text);
  console.log(`wrote ${arg('out')} (${text.length} bytes)`);
}
