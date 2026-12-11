#!/usr/bin/env node
// Captures the website's screenshots (#891) from the real interface in demo mode, so they are the application's own
// screens on its made-up sample games, not mock-ups. Run by hand when the interface changes; CI never runs it.
//
//   (cd frontend && NEXT_PUBLIC_DEMO_MODE=true npm run build)
//   node scripts/capture-website-screenshots.mjs [--dir=frontend/out]
//
// The demo's own notice bar is cropped off (it is not part of the application); the captions say the data is made up.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFromFrontend = createRequire(path.join(ROOT, 'frontend', 'package.json'));
const { chromium } = requireFromFrontend('@playwright/test');
// sharp is not a declared dependency of the frontend; it arrives with Next.js (npm ci in frontend/ installs it).
let sharp;
try {
  sharp = requireFromFrontend('sharp');
} catch {
  console.error('sharp is not installed. Run `npm ci` in frontend/ first.');
  process.exit(1);
}

const SHOTS = [
  { name: 'weakness-library', hash: '#weaknesses' },
  { name: 'game-analysis', hash: '#game-analysis', before: (p) => p.getByRole('button', { name: 'View analysis' }).first().click() },
  { name: 'practice', hash: '#puzzles' },
  { name: 'decision-timing', hash: '#long-decisions' },
  { name: 'progress', hash: '#progress', height: 640 }, // a short page: crop the empty space below the rows
];
const WIDTH = 1440;
const HEIGHT = 900;
const OUT_WIDTH = 1600;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };

const dirArg = process.argv.find((a) => a.startsWith('--dir='))?.slice(6);
const dir = path.resolve(dirArg ?? path.join(ROOT, 'frontend', 'out'));
if (!fs.existsSync(path.join(dir, 'index.html'))) {
  console.error(`No demo export in ${dir}. Build it first: (cd frontend && NEXT_PUBLIC_DEMO_MODE=true npm run build)`);
  process.exit(1);
}
const outDir = path.join(ROOT, 'website', 'assets', 'site', 'img');
fs.mkdirSync(outDir, { recursive: true });

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x').pathname;
  let file = path.join(dir, decodeURIComponent(url));
  if (path.relative(dir, file).startsWith('..')) return res.writeHead(403).end();
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 })).newPage();
for (const shot of SHOTS) {
  await page.goto(base + shot.hash);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.locator('main').waitFor();
  await page.waitForTimeout(800); // the board and cards finish drawing after the network is idle
  if (shot.before) {
    await shot.before(page);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(800);
  }
  const banner = await page.evaluate(() => document.querySelector('[role=note]')?.getBoundingClientRect().height ?? 0);
  const png = await page.screenshot({ clip: { x: 0, y: banner, width: WIDTH, height: shot.height ?? HEIGHT - banner } });
  const file = path.join(outDir, `${shot.name}.webp`);
  const info = await sharp(png).resize({ width: OUT_WIDTH }).webp({ quality: 82 }).toFile(file);
  console.log(`${path.relative(ROOT, file)}  ${info.width}x${info.height}  ${info.size} bytes`);
}
await browser.close();
server.close();
