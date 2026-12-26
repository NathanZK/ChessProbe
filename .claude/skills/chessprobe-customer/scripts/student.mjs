#!/usr/bin/env node
// Runs and operates a disposable "ChessProbe Student" copy of the installed desktop app. macOS only.
// Usage: student.mjs start [--db FILE] [--chesscom URL] | status | do 'JS' | engine 'FEN' [depth] [move] | stop
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const SOURCE_APP = process.env.CHESSPROBE_APP ?? '/Applications/ChessProbe.app';
const HOME = resolve(process.env.CHESSPROBE_STUDENT_HOME ?? join(homedir(), '.chessprobe-student'));
const APP = join(HOME, 'ChessProbe Student.app');
const DATA = join(HOME, 'data');
const DB = join(DATA, 'chessprobe.db');
const EVIDENCE = join(HOME, 'evidence', new Date().toLocaleDateString('sv'));
const PORT = Number(process.env.CHESSPROBE_STUDENT_PORT ?? 9333);
const BLOCKED = 'http://127.0.0.1:9'; // a closed port: nothing is fetched from Chess.com
const run = (command, ...args) => execFileSync(command, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

if (HOME.startsWith(join(homedir(), 'Library'))) throw new Error('The student home must not be inside ~/Library, where the real app keeps its data.');

/** Pid of the student's own app, found by its full path, so the user's ChessProbe can never match. */
function pid() {
  const app = existsSync(APP) ? realpathSync(APP) : APP;
  const line = run('ps', '-axo', 'pid=,command=').split('\n').find((l) => l.replace(/^\s*\d+\s+/, '').startsWith(join(app, 'Contents/MacOS/ChessProbe')));
  return line ? Number(line.trim().split(/\s+/)[0]) : null;
}

function shellLog() {
  const log = join(DATA, 'logs/shell-backend.log');
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('[shell]')) : [];
}

async function start(options) {
  if (pid()) return console.log('already running');
  const loads = () => shellLog().filter((l) => l.includes('window loaded')).length;
  const before = loads();
  mkdirSync(DATA, { recursive: true, mode: 0o700 });
  if (options.db && existsSync(DB)) throw new Error(`${DB} already exists. Keep it, or use another CHESSPROBE_STUDENT_HOME for a new student.`);
  // .backup reads a consistent copy, also while the source app is open, and never writes to the source.
  if (options.db) {
    const source = resolve(options.db);
    // A closed WAL database has no -wal file and can only be opened read-only as immutable.
    const mode = existsSync(`${source}-wal`) ? 'mode=ro' : 'immutable=1';
    run('sqlite3', `file:${encodeURI(source)}?${mode}`, `.backup '${DB}.partial'`);
    renameSync(`${DB}.partial`, DB);
  }
  // The app keeps the player's place under its own address. On a port shared with another ChessProbe it would open on a
  // random one instead and seem to forget, so each student gets its own.
  mkdirSync(join(DATA, 'shell'), { recursive: true });
  writeFileSync(join(DATA, 'shell/shell-config.json'), JSON.stringify({ port: PORT + 30000 }));
  rmSync(APP, { recursive: true, force: true }); // always the installed build, never a stale copy
  run('cp', '-Rc', SOURCE_APP, APP);
  const plist = join(APP, 'Contents/Info.plist');
  // Its own identifier keeps computer use off the user's app. CFBundleName stays: Electron finds its helpers by it.
  run('plutil', '-replace', 'CFBundleIdentifier', '-string', 'io.github.nathanzk.chessprobe.student', plist);
  run('plutil', '-replace', 'CFBundleDisplayName', '-string', 'ChessProbe Student', plist);
  // In the bundle, not only in this shell: however the copy is opened, it cannot reach the user's data directory.
  const env = { CHESSPROBE_DESKTOP_DATA_DIR: DATA, CHESS_PUBAPI_BASE_URL: options.chesscom ?? BLOCKED };
  run('plutil', '-replace', 'LSEnvironment', '-json', JSON.stringify(env), plist);
  const entitlements = join(HOME, 'entitlements.plist');
  run('sh', '-c', 'codesign -d --entitlements :- "$1" > "$2" 2>/dev/null', 'sh', SOURCE_APP, entitlements);
  run('codesign', '--force', '--sign', '-', '--options', 'runtime', '--entitlements', entitlements, APP);
  run('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', '-f', APP);
  run('open', '-g', APP, '--args', `--remote-debugging-port=${PORT}`);
  // Timed from the app's own log: macOS first checks the fresh copy, which a real player does not wait for.
  for (let i = 0; i < 400 && loads() === before; i++) await sleep(250);
  if (loads() === before) throw new Error('no window yet: see "status"');
  const at = (text) => Date.parse(shellLog().filter((l) => l.includes(text)).at(-1).split(' ')[1]);
  const address = shellLog().filter((l) => l.includes('window loaded')).at(-1);
  if (!address.includes(`:${PORT + 30000}/`)) console.log(`WARNING: port ${PORT + 30000} was taken, so the app opened without its saved place. Stop, free it and start again.`);
  console.log(`window ready, ${((at('window loaded') - at(' starting')) / 1000).toFixed(1)} s after the app started; data in ${DATA}`);
}

async function stop() {
  const id = pid();
  if (!id) return console.log('not running');
  process.kill(id, 'SIGTERM');
  for (let i = 0; i < 60 && pid(); i++) await sleep(250);
  console.log(pid() ? 'still stopping' : 'stopped');
}

function playwright() {
  const roots = [run('git', 'rev-parse', '--show-toplevel'), resolve(run('git', 'rev-parse', '--path-format=absolute', '--git-common-dir'), '..')];
  const root = roots.find((r) => existsSync(join(r, 'frontend/node_modules/playwright-core')));
  if (!root) throw new Error('Playwright is missing: run "npm ci" in frontend/.');
  return createRequire(join(root, 'frontend/'))('playwright-core');
}

/** What is on screen now: text and controls inside the window, not what is scrolled away or hidden. */
const visibleText = () => {
  const lines = [];
  const seen = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    const text = node.textContent.trim();
    // Cheapest test first: the library page alone holds thousands of text nodes far below the window.
    if (!text || !seen(el.getBoundingClientRect())) continue;
    if (el.closest('script,style,[data-square],[class*=material-symbols]') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const control = el.closest('button,a,select,label,[role=tab]');
    lines.push(control ? `[${text}${control.disabled ? ' (disabled)' : ''}]` : text);
  }
  for (const el of document.querySelectorAll('input,textarea')) if (seen(el.getBoundingClientRect())) lines.push(`<${el.type} ${el.placeholder || el.getAttribute('aria-label') || ''}: ${el.type === 'checkbox' ? el.checked : el.value}>`);
  return lines.join('\n');
};

async function act(source) {
  const browser = await playwright().chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  try {
    const page = browser.contexts()[0].pages()[0];
    page.setDefaultTimeout(5000);
    const square = (name, n = 0) => page.locator(`[data-square="${name}"]:visible`).nth(n);
    const tools = {
      page,
      sleep,
      /** Prints what the student can see. */
      look: async () => console.log(await page.evaluate(visibleText)),
      /** Saves a screenshot as evidence and prints its path. */
      shot: async (name) => {
        mkdirSync(EVIDENCE, { recursive: true });
        const path = join(EVIDENCE, `${name}.png`);
        await page.screenshot({ path });
        console.log(path);
      },
      press: async (name, n = 0) => {
        const named = (exact) => page.getByRole('button', { name, exact }).or(page.getByRole('tab', { name, exact })).filter({ visible: true });
        const button = ((await named(true).count()) ? named(true) : named(false)).nth(n);
        if (await button.isDisabled()) throw new Error(`"${name}" is on screen but disabled`);
        await button.click();
      },
      /** Drags a piece like a hand does. `n` picks the board when several are shown. */
      drag: async (from, to, n = 0) => square(from, n).dragTo(square(to, n), { steps: 8 }),
      click: async (from, to, n = 0) => { await square(from, n).click(); await square(to, n).click(); },
      /** Piece placement drawn on board `n`, as the first field of a FEN. */
      board: (n = 0) => page.evaluate((index) => {
        const count = new Map();
        const at = {};
        for (const sq of document.querySelectorAll('[data-square]')) {
          if (!sq.checkVisibility()) continue;
          const name = sq.dataset.square;
          const nth = count.get(name) ?? 0;
          count.set(name, nth + 1);
          const piece = sq.querySelector('[data-piece]')?.dataset.piece;
          if (nth === index && piece) at[name] = piece[0] === 'w' ? piece[1] : piece[1].toLowerCase();
        }
        return [8, 7, 6, 5, 4, 3, 2, 1].map((r) => [...'abcdefgh'].map((f) => at[f + r] ?? '1').join('').replace(/1+/g, (s) => s.length)).join('/');
      }, n),
      /** Writes a line to the notebook. */
      note: (text) => appendFileSync(join(HOME, 'notebook.md'), `${text}\n`),
    };
    const AsyncFunction = (async () => {}).constructor;
    const result = await new AsyncFunction(...Object.keys(tools), source)(...Object.values(tools));
    if (result !== undefined) console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 1));
  } finally {
    await browser.close(); // disconnects only; the app keeps running
  }
}

/** Best three moves, and the given move if any, scored for the side to move, by the engine the app itself ships. */
async function engine(fen, depth = '18', move) {
  const sf = spawn(join(SOURCE_APP, 'Contents/Resources/engine/stockfish'));
  let out = '';
  sf.stdout.on('data', (chunk) => (out += chunk));
  const search = async (options, go) => {
    out = '';
    sf.stdin.write(`${options}\nposition fen ${fen}\n${go}\n`);
    while (!/^bestmove/m.test(out)) await sleep(20);
    const last = {};
    for (const m of out.matchAll(/ depth (\d+) .*?multipv (\d+) score (cp|mate) (-?\d+) .*? pv (.+)/g)) last[m[2]] = m;
    for (const [, d, , kind, value, pv] of Object.values(last)) console.log(`${kind === 'cp' ? (value / 100).toFixed(2) : `mate ${value}`}\tdepth ${d}\t${pv.split(' ').slice(0, 10).join(' ')}`);
  };
  await search('setoption name MultiPV value 3', `go depth ${depth}`);
  if (move) { console.log(`-- ${move}`); await search('setoption name MultiPV value 1', `go depth ${depth} searchmoves ${move}`); }
  sf.stdin.write('quit\n');
}

const [command, ...rest] = process.argv.slice(2);
const option = (name) => (rest.includes(`--${name}`) ? rest[rest.indexOf(`--${name}`) + 1] : undefined);
if (command === 'start') await start({ db: option('db'), chesscom: option('chesscom') });
else if (command === 'stop') await stop();
else if (command === 'status') {
  console.log([pid() ? `running, pid ${pid()}` : 'not running', ...shellLog().slice(-3)].join('\n'));
} else if (command === 'do') await act(rest[0]).catch((error) => { console.error(`failed: ${error.message.split('\n').slice(0, 4).join('\n')}`); process.exitCode = 1; });
else if (command === 'engine') await engine(...rest);
else console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 3).join('\n'));
