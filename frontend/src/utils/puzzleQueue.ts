import type { Puzzle, PuzzleWeakness, WeaknessDescription } from '@/types/puzzle';
import { evaluationLossName, type EvaluationLossSeverity } from '@/utils/severityNames';

/*
 * The practice queue as a flat list in practice order. A weakness is a run of neighbouring items with one cluster
 * id; a list without weaknesses is one run. Items are told apart by identity, so a verdict that arrives for a queue
 * that has since been replaced finds nothing to change.
 */

export const clusterTypeName = (type: PuzzleWeakness['clusterType']) => (type === 'DYNAMIC' ? 'Dynamic' : 'Structural');

export const weaknessName = (type: PuzzleWeakness['clusterType'], rank: number) => `${clusterTypeName(type)} weakness ${rank}`;

/** Where a weakness's mistakes happen, such as "Middlegame as White, around move 14"; null when nothing is shared. */
export function weaknessSentence(description: WeaknessDescription | null | undefined): string | null {
  if (!description) return null;
  const { phase, playerColor, typicalMove } = description;
  const where = [
    phase && phase[0] + phase.slice(1).toLowerCase(),
    playerColor && `as ${playerColor === 'WHITE' ? 'White' : 'Black'}`,
  ].filter(Boolean).join(' ');
  const sentence = [where, typicalMove && `around move ${typicalMove}`].filter(Boolean).join(', ');
  return sentence ? sentence[0].toUpperCase() + sentence.slice(1) : null;
}

const clusterOf = (puzzle: Puzzle | undefined) => puzzle?.weakness?.clusterId ?? '';

/** The first index and the past-the-end index of the weakness holding `index`. */
export function runAt(items: Puzzle[], index: number): [number, number] {
  const cluster = clusterOf(items[index]);
  let start = index;
  while (start > 0 && clusterOf(items[start - 1]) === cluster) start--;
  let end = index + 1;
  while (end < items.length && clusterOf(items[end]) === cluster) end++;
  return [start, end];
}

export function nextWeakness(items: Puzzle[], index: number): number | null {
  const [, end] = runAt(items, index);
  return end < items.length ? end : null;
}

export function previousWeakness(items: Puzzle[], index: number): number | null {
  const [start] = runAt(items, index);
  return start > 0 ? runAt(items, start - 1)[0] : null;
}

/**
 * `missed` again at the end of its weakness, unless it is already waiting there; null when nothing changes.
 * The returned index keeps the item at `openIndex` open.
 */
export function requeue(items: Puzzle[], missed: Puzzle, openIndex: number): { items: Puzzle[]; index: number } | null {
  const at = items.indexOf(missed);
  if (at === -1) return null;
  const [, end] = runAt(items, at);
  if (items.slice(at + 1, end).some((item) => item.puzzleId === missed.puzzleId)) return null;
  return {
    items: [...items.slice(0, end), { ...missed }, ...items.slice(end)],
    index: end <= openIndex ? openIndex + 1 : openIndex,
  };
}

/** The queue without the copy of `solved` that waits after `openIndex` for being missed; null when none waits. */
export function settle(items: Puzzle[], solved: Puzzle, openIndex: number): Puzzle[] | null {
  const waits = items.findIndex((item, at) => at > openIndex && slotOf(item) === slotOf(solved) && isAgain(items, at));
  return waits === -1 ? null : items.filter((_, at) => at !== waits);
}

/** Whether the item is a missed puzzle that waits again at the end of its weakness. */
const isAgain = (items: Puzzle[], index: number) =>
  items.slice(runAt(items, index)[0], index).some((item) => item.puzzleId === items[index].puzzleId);

/**
 * The queue read again: the misses still waiting after `openIndex` wait in it too, and it opens at the slot `left`,
 * else at the same item.
 */
export function carryOver(fresh: Puzzle[], items: Puzzle[], openIndex: number, left: string | null = null): { items: Puzzle[]; index: number } {
  const index = resumeIndex(fresh, left ?? (items[openIndex] ? slotOf(items[openIndex]) : null));
  return items.reduce((queue, missed, at) => {
    const same = at > openIndex && isAgain(items, at) && queue.items.find((item) => slotOf(item) === slotOf(missed));
    return (same && requeue(queue.items, same, queue.index)) || queue;
  }, { items: fresh, index });
}

export function queueLabel(items: Puzzle[], index: number): string {
  const weakness = items[index]?.weakness;
  if (!weakness) return `Puzzle ${index + 1} of ${items.length}`;
  const band = evaluationLossName(weakness.criticality as EvaluationLossSeverity);
  return [
    `Puzzle ${weakness.indexInWeakness} of ${weakness.puzzleCount}`,
    weaknessName(weakness.clusterType, weakness.rank),
    band && `${band} on average`,
    isAgain(items, index) && 'Again: you missed it',
  ].filter(Boolean).join(' · ');
}

/** What is stored to come back to this item after a reload. */
export const slotOf = (puzzle: Puzzle) => [puzzle.puzzleId, clusterOf(puzzle)].filter(Boolean).join(' ');

/** The saved slot, else the same puzzle under another weakness (a rebuild renames them), else the top. */
export function resumeIndex(items: Puzzle[], saved: string | null): number {
  if (!saved) return 0;
  const exact = items.findIndex((item) => slotOf(item) === saved);
  if (exact !== -1) return exact;
  const [puzzleId] = saved.split(' ');
  return Math.max(0, items.findIndex((item) => item.puzzleId === puzzleId));
}
