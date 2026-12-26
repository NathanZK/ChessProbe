#!/usr/bin/env node
// Stands in for Chess.com on this computer, so a first run can import real games without contacting it.
// Usage: archive.mjs DATABASE [newest games to keep per month and speed, default 25] [port, default 8099]
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [file, keep = 25, port = 8099] = process.argv.slice(2);
if (!file) throw new Error('usage: archive.mjs DATABASE [games per month and speed] [port]');
const path = resolve(file);
const db = new DatabaseSync(`file:${encodeURI(path)}?${existsSync(`${path}-wal`) ? 'mode=ro' : 'immutable=1'}`, { readOnly: true });
const games = db.prepare('select platform_game_id url, played_at at, time_control speed, white_username white, black_username black, pgn from game order by played_at desc').all();

const played = {};
for (const g of games) for (const name of [g.white, g.black]) played[name.toLowerCase()] = (played[name.toLowerCase()] ?? 0) + 1;
const player = Object.entries(played).sort((a, b) => b[1] - a[1])[0][0];

const months = {};
const kept = {};
for (const g of games) {
  const month = new Date(Number(g.at)).toISOString().slice(0, 7).replace('-', '/');
  const key = month + g.speed;
  if ((kept[key] = (kept[key] ?? 0) + 1) > Number(keep)) continue;
  const tag = (name) => g.pgn.match(new RegExp(`\\[${name} "([^"]*)"`))?.[1];
  const side = (username, elo, win) => ({ username, uuid: username, rating: Number(tag(elo)) || 0, result: tag('Result') === '1/2-1/2' ? 'agreed' : tag('Result') === win ? 'win' : 'resigned' });
  (months[month] ??= []).push({
    url: g.url, pgn: g.pgn, time_control: tag('TimeControl'), end_time: Math.floor(Number(g.at) / 1000), rated: true, time_class: g.speed, rules: 'chess',
    white: side(g.white, 'WhiteElo', '1-0'), black: side(g.black, 'BlackElo', '0-1'),
  });
}

const base = `/pub/player/${player}`;
createServer((request, response) => {
  const url = request.url.toLowerCase();
  const month = url.startsWith(`${base}/games/`) && url.match(/(\d{4}\/\d\d)$/)?.[1];
  let body = null;
  if (url === base) body = { username: player, player_id: 1, status: 'basic' };
  else if (url === `${base}/games/archives`) body = { archives: Object.keys(months).sort().map((m) => `http://127.0.0.1:${port}${base}/games/${m}`) };
  else if (month) body = { games: months[month] ?? [] };
  response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body ?? { code: 0, message: 'not found' }));
}).listen(Number(port), '127.0.0.1', () => console.log(`${player}: ${Object.entries(months).map(([m, g]) => `${m} ${g.length}`).join(', ')}; http://127.0.0.1:${port}`));
