import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildWebNotices, markdownToHtml, page } from '../build-web-notices.mjs';
import { MIT_STATEMENT, NON_AFFILIATION } from '../lib/statements.mjs';

const root = join(import.meta.dirname, '..', '..');
const read = (file) => readFileSync(join(root, file), 'utf8');

test('Markdown from the generator becomes headings, lists, preformatted licence text and escaped paragraphs', () => {
  const html = markdownToHtml(['## Fonts', '', '### A <b> 1.0', '', '- Licence: MIT', '- Source: https://example.org/a?x=1&y=2.', '', 'A paragraph', 'on two lines.', '', '    <script>alert(1)</script>', '    second', ''].join('\n'));
  assert.match(html, /<h2 id="fonts">Fonts<\/h2>/);
  assert.match(html, /<h3 id="a-b-1-0">A &lt;b&gt; 1\.0<\/h3>/);
  assert.match(html, /<ul><li>Licence: MIT<\/li><li>Source: <a href="https:\/\/example\.org\/a\?x=1&amp;y=2">https:\/\/example\.org\/a\?x=1&amp;y=2<\/a>\.<\/li><\/ul>/);
  assert.match(html, /<p>A paragraph on two lines\.<\/p>/);
  assert.match(html, /<pre>&lt;script&gt;alert\(1\)&lt;\/script&gt;\nsecond<\/pre>/);
  assert.equal(/<script/i.test(html), false);
});

test('the page works without JavaScript, links the stylesheet of the site and carries both statements', () => {
  const html = page('<p>x</p>');
  assert.equal(/<script\b/i.test(html), false);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<main id="main">/);
  assert.equal(html.match(/<h1\b/g)?.length, 1);
  assert.ok(html.includes(NON_AFFILIATION));
  assert.ok(html.includes(MIT_STATEMENT));
  assert.match(html, /href="\.\.\/assets\/site\/site\.css"/);
});

test('the non-affiliation statement is the same on the README, the website and the notices page', () => {
  for (const file of ['README.md', 'website/index.html']) assert.ok(read(file).includes(NON_AFFILIATION), `${file} must say: ${NON_AFFILIATION}`);
  assert.ok(page('').includes(NON_AFFILIATION));
});

test('the README reproduces the Cburnett licence text exactly as the policy file records it', () => {
  const readme = read('README.md');
  const text = read('licenses/texts/BSD-3-cburnett-chess-pieces.txt').trim();
  assert.ok(readme.includes(text), 'README.md must carry licenses/texts/BSD-3-cburnett-chess-pieces.txt verbatim');
  assert.match(readme, /Cburnett/);
});

test('the notices page of the real demo export builds, and says what the policy says', { skip: (!existsSync(join(root, 'frontend', 'out')) || !existsSync(join(root, 'frontend', 'node_modules'))) && !process.env.CHESSPROBE_REQUIRE_UI ? 'no demo export' : false }, () => {
  const html = buildWebNotices({ root, ui: join(root, 'frontend', 'out') });
  assert.match(html, /<h2 id="artwork">Artwork<\/h2>/);
  assert.match(html, /Redistributions in binary form must reproduce the above copyright notice/);
  assert.match(html, /generate-sounds\.mjs/);
});
