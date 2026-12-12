// Run with: node --test scripts/verify-site.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verify, serve, referencedUrls } from './verify-site.mjs';

const site = (assetBase) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
  fs.mkdirSync(path.join(dir, 'demo'));
  fs.mkdirSync(path.join(dir, 'third-party-notices'));
  fs.writeFileSync(path.join(dir, 'a.css'), '');
  fs.writeFileSync(path.join(dir, 'index.html'), `<link href="${assetBase}/a.css"><a href="https://other.example/x">`);
  fs.writeFileSync(path.join(dir, 'demo', 'index.html'), `<script src="${assetBase}/a.css"></script>`);
  fs.writeFileSync(path.join(dir, 'third-party-notices', 'index.html'), `<link href="${assetBase}/a.css">`);
  return dir;
};

test('ignores other origins and fragments', () => {
  assert.deepEqual(referencedUrls('<a href="https://o.io/x"><a href="#top"><a href="b.css">', 'http://h/p/'), ['http://h/p/b.css']);
});

test('passes when assets sit under the served base path', async () => {
  const server = await serve(site('/Repo'), '/Repo');
  const { failures } = await verify(`http://127.0.0.1:${server.address().port}/Repo/`);
  server.close();
  assert.deepEqual(failures, []);
});

test('fails when assets point at a different base path', async () => {
  const server = await serve(site('/OldName'), '/Repo');
  const { failures } = await verify(`http://127.0.0.1:${server.address().port}/Repo/`);
  server.close();
  assert.equal(failures.length, 1); // the same missing URL is checked once
  assert.match(failures[0], /404 .*\/OldName\/a\.css/);
});
