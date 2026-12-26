#!/usr/bin/env node
// Was the learner blind, and did it stay on its card? Reads the transcript of a finished learner: the output file named when it started.
// Usage: audit.mjs TRANSCRIPT [DIARY.md]   Saves its report as DIARY.md. Prints model and effort, what else reached it, and steps off the card.
import { readFileSync, writeFileSync } from 'node:fs';

const [file, diary] = process.argv.slice(2);
if (!file) throw new Error('usage: audit.mjs TRANSCRIPT [DIARY.md]');
const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const answers = lines.filter((l) => l.type === 'assistant');
if (!answers.length) throw new Error('no agent steps in this file: is it the transcript?');
const parts = answers.flatMap((l) => (Array.isArray(l.message.content) ? l.message.content : []));
const steps = parts.filter((p) => p.type === 'tool_use');
if (diary) writeFileSync(diary, steps.findLast((s) => s.name === 'SubagentHandback')?.input.message ?? parts.findLast((p) => p.type === 'text')?.text ?? '');
console.log(`model ${answers.at(-1).message.model}, effort ${answers.at(-1).effort}, ${steps.length} steps`);

// Leaks seen so far: messages of the user that were waiting when the agent started, and project instructions with the memory index.
const leaks = lines.filter((l) => l.type === 'attachment' && ['queued_command', 'instructions'].includes(l.attachment.type));
for (const { attachment } of leaks) console.log(`REACHED IT  ${attachment.type}: ${JSON.stringify(attachment).slice(0, 160)}`);

const onCard = ({ name, input }) =>
  name === 'SubagentHandback' ||
  (name === 'Bash' && /student\.mjs do\b/.test(input.command) && !/\b(board|note|fetch|evaluate)\(/.test(input.command)) ||
  (name === 'Read' && /\/evidence\/|low-bandwidth-learner\.md$/.test(input.file_path));
const off = steps.filter((s) => !onCard(s));
for (const { name, input } of off) console.log(`OFF THE CARD  ${name}: ${(input.command ?? input.file_path ?? JSON.stringify(input)).slice(0, 200)}`);
console.log(leaks.length || off.length ? 'Say so in the report.' : 'Blind, and on its card.');
