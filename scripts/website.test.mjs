// The landing page (website/, #891): checks that need no browser. It must work without JavaScript, load nothing from
// other hosts, and have every local link, image and font present. The deployed site is loaded by scripts/verify-site.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSite, docsIndex } from './build-docs-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'website');
const html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(SITE, 'assets/site/site.css'), 'utf8');
// Routes the rest of the Pages build provides next to the landing page (docs.yml): the demo, the docs home, the API contract.
const SITE_ROUTES = ['demo/', 'docs/', 'API_CONTRACT.html', 'third-party-notices/'];

/** Pixel size of a WebP file, read from its header (lossy VP8, lossless VP8L or extended VP8X). */
function webpSize(file) {
  const b = fs.readFileSync(file);
  assert.equal(b.toString('ascii', 0, 4) + b.toString('ascii', 8, 12), 'RIFFWEBP', `${file} is a WebP file`);
  const kind = b.toString('ascii', 12, 16);
  if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  if (kind === 'VP8L') { const bits = b.readUInt32LE(21); return [1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)]; }
  throw new Error(`unknown WebP chunk ${kind}`);
}

const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const tags = (name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'g'))].map((m) => attrs(m[0]));

test('works without JavaScript: no script elements and no inline event handlers', () => {
  assert.equal(/<script\b/i.test(html), false);
  assert.equal(/\son[a-z]+\s*=/i.test(html), false);
});

test('document basics: language, viewport, one title, description, a single h1', () => {
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.equal(html.match(/<title>/g)?.length, 1);
  assert.ok(tags('meta').some((m) => m.name === 'description' && m.content.length > 50));
  assert.equal(html.match(/<h1\b/g)?.length, 1);
  assert.match(html, /<main id="main">/);
  assert.match(html, /href="#main"/);
});

test('every image has alt text and its size, and exists', () => {
  const images = tags('img');
  assert.ok(images.length >= 5);
  for (const img of images) {
    assert.ok(img.alt && img.alt.length > 20, `alt text for ${img.src}`);
    assert.ok(img.width && img.height, `width and height for ${img.src}`);
    assert.ok(fs.existsSync(path.join(SITE, img.src)), `${img.src} exists`);
    assert.deepEqual([Number(img.width), Number(img.height)], webpSize(path.join(SITE, img.src)), `${img.src}: width and height match the file`);
  }
});

test('each screenshot opens its full-size file, so small text can be read', () => {
  const links = [...html.matchAll(/<a class="enlarge" href="([^"]+)"[^>]*>\s*<img src="([^"]+)"/g)];
  assert.equal(links.length, tags('img').length);
  for (const [, href, src] of links) assert.equal(href, src);
});

test('local links and files resolve to a file in website/ or to a route the Pages build provides', () => {
  const targets = [...tags('a'), ...tags('link'), ...tags('img')].map((t) => t.href ?? t.src).filter(Boolean);
  for (const target of targets) {
    if (/^(https?:|mailto:|#)/.test(target) || target === './') continue;
    const rel = target.split('#')[0];
    assert.ok(SITE_ROUTES.includes(rel) || fs.existsSync(path.join(SITE, rel)), `${target} resolves`);
    assert.equal(target.startsWith('/'), false, `${target} must be relative so it works under any base path`);
  }
});

test('every in-page anchor has a target', () => {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const { href } of tags('a')) if (href?.startsWith('#')) assert.ok(ids.has(href.slice(1)), `${href} has a target`);
});

test('loads nothing from other hosts: external URLs are only links the visitor follows', () => {
  for (const t of [...tags('link'), ...tags('img')]) assert.equal(/^https?:/.test(t.href ?? t.src ?? ''), false, `${t.href ?? t.src}`);
  assert.equal(/url\(\s*["']?https?:/i.test(css), false);
  assert.equal(/@import/i.test(css), false);
});

test('fonts named in the stylesheet exist', () => {
  const urls = [...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].replace(/["']/g, ''));
  assert.ok(urls.length >= 2);
  for (const url of urls) assert.ok(fs.existsSync(path.join(SITE, 'assets/site', url)), `${url} exists`);
});

test('installer links name one desktop release, and the page says it is an unsigned preview', () => {
  const installers = tags('a').map((a) => a.href).filter((href) => /\.(dmg|exe|deb)$/i.test(href ?? ''));
  assert.ok(installers.length > 0);
  const [, version] = installers[0].match(/\/releases\/download\/desktop-v([\d.]+)\//) ?? [];
  assert.ok(version, `${installers[0]} is an asset of a desktop-v release`);
  const base = 'https://github.com/NathanZK/ChessProbe/releases';
  for (const href of installers) assert.ok(href.startsWith(`${base}/download/desktop-v${version}/ChessProbe-${version}-`), href);
  assert.ok(tags('a').some((a) => a.href === `${base}/tag/desktop-v${version}`), 'links the release page of the same tag');
  assert.match(html, /early preview/i);
  assert.match(html, /not code-signed or notarised/i);
  assert.match(html, /answers from recorded sample data/i);
  assert.match(html, /not affiliated with or endorsed by Chess\.com/);
});

test('the footer states the licence of the code and that third-party components keep theirs', () => {
  const license = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
  assert.match(license, /^MIT License\n/, 'the repository licence is the MIT License');
  assert.match(html, /released under the <a href="https:\/\/github\.com\/NathanZK\/ChessProbe\/blob\/main\/LICENSE">MIT License<\/a>/);
  assert.match(html, /Third-party components keep their own licences/);
  assert.match(html, /<a href="third-party-notices\/">third-party notices<\/a>/);
  assert.match(html, /pieces in the screenshots are by Cburnett, used under the BSD licence/);
});

test('the built site has the landing page at its root and a docs home whose links all resolve', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'website-test-'));
  try {
    const broken = buildSite({ out, sourceUrl: 'https://github.com/NathanZK/ChessProbe/blob/main', baseurl: '/ChessProbe' });
    assert.deepEqual(broken, []);
    assert.equal(fs.readFileSync(path.join(out, 'index.html'), 'utf8'), html);
    // Pages: a README with front matter only becomes its folder's index when this is set (docs/generated/ relies on it),
    // and the root README must keep its own address so it does not replace the landing page.
    assert.match(fs.readFileSync(path.join(out, '_config.yml'), 'utf8'), /readme_index:\n\s+with_frontmatter: true/);
    assert.match(fs.readFileSync(path.join(out, 'README.md'), 'utf8'), /^permalink: \/README\.html$/m);
    assert.equal(/^permalink:/m.test(fs.readFileSync(path.join(out, 'docs/generated/README.md'), 'utf8')), false);
    assert.ok(fs.existsSync(path.join(out, 'assets/site/site.css')));
    const index = fs.readFileSync(path.join(out, 'docs/index.md'), 'utf8');
    assert.match(index, /^title: "ChessProbe documentation"/m);
    for (const [, target] of index.matchAll(/\]\(([^)#]+)\)/g)) {
      assert.ok(fs.existsSync(path.resolve(out, 'docs', target)), `${target} exists in the staged site`);
    }
    assert.equal(docsIndex(ROOT), index);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
