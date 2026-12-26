import type { Puzzle } from '@/types/puzzle';

/** The first answer to each puzzle of one pass through a set: true when it was solved without a miss. */
export type PassResults = Readonly<Record<string, boolean>>;

export const withResult = (results: PassResults, puzzleId: string, solved: boolean): PassResults =>
  puzzleId in results ? results : { ...results, [puzzleId]: solved };

/** What is said when a set ends. `comesSooner`: misses are stored, so scheduling brings them back before solved ones. */
export function summaryLines(results: PassResults, items: Puzzle[], comesSooner: boolean): string[] {
  const ids = [...new Set(items.map((item) => item.puzzleId))];
  const answered = ids.filter((id) => id in results);
  const solved = answered.filter((id) => results[id]).length;
  const missed = answered.length - solved;
  return [
    `You practised ${answered.length} of ${ids.length} ${ids.length === 1 ? 'puzzle' : 'puzzles'}.`,
    `Solved first time: ${solved}. Missed: ${missed}.`,
    ...(missed > 0 && comesSooner ? ['Missed puzzles come back sooner than ones you solve first time.'] : []),
  ];
}
