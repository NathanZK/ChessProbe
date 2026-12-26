// Run: node --test .claude/skills/chessprobe-low-bandwidth/scripts/audit.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const dir = mkdtempSync(join(tmpdir(), 'audit-'));
const step = (name, input) => ({ type: 'assistant', effort: 'medium', message: { model: 'some-model', content: [{ type: 'tool_use', name, input }] } });
const look = step('Bash', { command: "CHESSPROBE_STUDENT_PORT=1 node x/student.mjs do 'await look()'" });
const done = step('SubagentHandback', { message: 'my evening' });
const audit = (lines) => {
  const file = join(dir, 'transcript.jsonl');
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'));
  return spawnSync('node', [join(import.meta.dirname, 'audit.mjs'), file, join(dir, 'diary.md')], { encoding: 'utf8' });
};

test('passes a learner that saw only its card, and saves its diary', () => {
  const { stdout } = audit([look, step('Read', { file_path: '/h/evidence/2026-12-26/a01.png' }), done]);
  assert.match(stdout, /model some-model, effort medium, 3 steps/);
  assert.match(stdout, /Blind, and on its card/);
  assert.equal(readFileSync(join(dir, 'diary.md'), 'utf8'), 'my evening');
});

test('names what reached the learner', () => {
  assert.match(audit([{ type: 'attachment', attachment: { type: 'queued_command', prompt: 'the plan' } }, look, done]).stdout, /REACHED IT {2}queued_command.*the plan/);
});

for (const [what, off] of [
  ['a source file', step('Read', { file_path: '/repo/frontend/src/a.tsx' })],
  ['another command', step('Bash', { command: 'git log' })],
  ['the board as text', step('Bash', { command: "node x/student.mjs do 'return board()'" })],
]) test(`names ${what} as off the card`, () => assert.match(audit([look, off, done]).stdout, /OFF THE CARD/));

test('refuses a file without agent steps', () => assert.notEqual(audit([{ type: 'user' }]).status, 0));
