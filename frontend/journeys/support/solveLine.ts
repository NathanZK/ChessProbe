import { expect, type Page } from '@playwright/test';
import { Chess } from 'chess.js';
import { populated, read } from './journeyEnv';
import { deriveMoveSquares } from './practiceDom';

/** Playing the practice board on any backend, with the answers of the engine the page itself asks. */

export type Candidate = { move: string; resultingFen: string; evalCp?: number | null; evalLoss?: number | null };
export type Continuation = { fen: string; candidates: Candidate[] };

/** The engine works at its real depth here; an answer may take longer than the shared walks allow for. */
export const ENGINE_TIMEOUT = 120_000;

export const board = (page: Page) => page.locator('[data-testid="practice-board-area"]');
/** Placement, side to move, castling and en passant: the position, without the move counters a page may reset. */
export const position = (fen: string) => fen.trim().split(/\s+/).slice(0, 4).join(' ');

export async function boardFen(page: Page): Promise<string> {
  await expect(board(page)).toHaveAttribute('data-board-fen', /\S+ [wb] /);
  return (await board(page).getAttribute('data-board-fen')) ?? '';
}

/** A move as the page writes it. The engine names its moves in coordinates ("g1f3"). */
export function toSan(fen: string, move: string): string {
  const coordinates = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(move);
  return coordinates ? new Chess(fen).move({ from: coordinates[1], to: coordinates[2], promotion: coordinates[3] }).san : move;
}

/**
 * Plays a move on the practice board by clicking its squares. Scoped to that board: the page a practice view was
 * opened from stays mounted behind it, with boards of its own.
 */
export async function play(page: Page, fen: string, san: string): Promise<void> {
  const { from, to } = deriveMoveSquares(fen, san);
  await board(page).locator(`[data-square="${from}"]`).click();
  await page.waitForTimeout(60);
  await board(page).locator(`[data-square="${to}"]`).click();
}

/** The engine's candidate moves for a position, best first, each with a real evaluation. */
export async function engineCandidates(page: Page, fen: string): Promise<Candidate[]> {
  const answer = await read<Continuation>(page, `/puzzles/continuation?fen=${encodeURIComponent(fen)}&mode=ENGINE`);
  populated(answer.candidates, 'engine candidates');
  for (const candidate of answer.candidates) expect(typeof candidate.evalCp, `an engine evaluation for ${candidate.move}`).toBe('number');
  return answer.candidates;
}

/** The engine's best move for a position, in the page's notation. */
export async function engineBest(page: Page, fen: string): Promise<string> {
  return toSan(fen, (await engineCandidates(page, fen))[0].move);
}

/**
 * Solves the position on the practice board, starting with `first` or else the engine's best move. A line is solved only
 * when all of it is played (flowchart 2.3, "Moves-left counter"): the page plays the opponent's forced replies, and each
 * of your further moves is again the engine's best.
 */
export async function solveLine(page: Page, first?: string): Promise<void> {
  const start = await boardFen(page);
  let move = first;
  for (let played = 1, solved = false; !solved; played += 1) {
    expect(played, 'your moves in the forcing line').toBeLessThanOrEqual(8);
    const fen = await boardFen(page);
    await play(page, fen, move ?? (await engineBest(page, fen)));
    move = undefined;
    // Either the puzzle is solved, or the page has played the forced reply and it is your move again.
    await expect
      .poll(
        async () => {
          const status = await board(page).getAttribute('data-feedback-status');
          const now = (await board(page).getAttribute('data-board-fen')) ?? '';
          if (status === 'IDLE' && (now === fen || now.split(' ')[1] !== start.split(' ')[1])) return 'EVALUATING';
          return status;
        },
        { message: 'the move is accepted', timeout: ENGINE_TIMEOUT }
      )
      .toMatch(/^(CORRECT|IDLE)$/);
    solved = (await board(page).getAttribute('data-feedback-status')) === 'CORRECT';
  }
}
