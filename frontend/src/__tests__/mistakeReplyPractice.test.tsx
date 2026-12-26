import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PracticePuzzlesView, type PracticePuzzlesViewHandle } from '../components/PracticePuzzlesView';
import * as api from '../services/api';
import type { Puzzle } from '../types/puzzle';
const moves = vi.hoisted(() => [['a2','a3'],['h2','h3'],['e2','e4'],['b2','b3'],['g2','g3']]);
const demo = vi.hoisted(() => ({ on: false }));
vi.mock('@/demo/demoMode', async () => ({ ...(await vi.importActual<object>('@/demo/demoMode')), get isDemo() { return demo.on; } }));
vi.mock('react-chessboard', () => ({ Chessboard: ({ options }: { options: { position?: string; onPieceDrop?: (a: object) => boolean } }) => (
  <div data-testid="cb" data-position={options.position}>{moves.map(([a, b]) => <button key={b} data-testid={b} onClick={() => options.onPieceDrop?.({ sourceSquare: a, targetSquare: b })} />)}</div>) }));
vi.mock('../services/soundService', () => ({ playSound: vi.fn(), soundService: { playSound: vi.fn(), isSoundEnabled: vi.fn(() => true) } }));
vi.mock('../services/api', async () => ({ ...(await vi.importActual<typeof import('../services/api')>('../services/api')), fetchPuzzles: vi.fn(), fetchPuzzleContinuation: vi.fn(), submitTrainingAttempt: vi.fn(), evaluateMove: vi.fn(), explainMistake: vi.fn(), recordPuzzleEvent: vi.fn(), fetchPuzzleAttemptCount: vi.fn() }));
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const p = (id: string, over = {}): Puzzle => ({ puzzleId: id, positionId: id, playerColor: 'WHITE', fen: START, targetMove: 'e4', openingTitle: id, acceptableMoves: [], movesPlayed: [], priority: 1, timesReached: 1, mistakeCount: 1, mistakeRate: 100, ...over });
const ref = React.createRef<PracticePuzzlesViewHandle | null>(); const gate = Promise.resolve(true);
const open = async (...ps: Puzzle[]) => {
  render(<PracticePuzzlesView actionsRef={ref} sessionStatus="authenticated" sessionUserId="u" activeAccountId="a" activeUsername="t" sessionGatePromise={gate} sessionGateOpen onNavigateTab={vi.fn()} />);
  await act(async () => { ref.current!.selectPracticeFromLibrary(ps[0], ps, 'weaknesses'); });
};
const play = (m: string) => act(async () => { fireEvent.click(screen.getByTestId(m)); });
const pos = () => screen.getByTestId('cb').getAttribute('data-position');
const click = (n: string | RegExp) => act(async () => { fireEvent.click(screen.getAllByRole('button', { name: n })[0]); });
const missedIdea = { kind: 'MISSED_CAPTURE' as const, move: 'e4', piece: 'KNIGHT', square: 'e4', forPawn: false, targets: [], mateIn: null, revealsBestMove: true };
beforeEach(() => {
  demo.on = false;
  vi.resetAllMocks(); localStorage.clear();
  vi.mocked(api.fetchPuzzles).mockResolvedValue([]); vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
  vi.mocked(api.recordPuzzleEvent).mockResolvedValue(undefined);
  vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 0, failedCount: 0 });
  vi.mocked(api.submitTrainingAttempt).mockImplementation(async (x) => ({ ...x, recordedAt: '2026-12-04T00:00:00Z' }));
  vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => ({ fen, move, bestMove: 'e4', bestEvalCp: 30, evalCp: -90, evalLoss: 1.2, maxEvalLoss: 0.8, threshold: 0.8, acceptable: false }));
  vi.mocked(api.explainMistake).mockResolvedValue({ reply: ['e5', 'e4', 'd5'], idea: null });
});
afterEach(cleanup);
it('shows the puzzle, not the old preview, for the same miss after Try again', async () => {
  await open(p('one')); await play('a3'); await click('Show e5 on the board'); await click('Next');
  await click(/try again/i); expect(pos()).toBe(START);
  await play('a3'); expect(pos()).toBe(START);
});
it('does not bring a preview back after Blindfold', async () => {
  await open(p('one')); await play('a3'); await click('Show e5 on the board');
  await click(/train blindfold/i); expect(screen.queryByTestId('mistake-reply')).toBeNull();
  await click(/reveal board/i);
  // The line starts after a3, and holds nothing of the preview.
  expect(pos()).toMatch(/pppppppp\/8\/8\/8\/P7/);
});
it('stops the line before the answer to the puzzle', async () => {
  await open(p('one')); await play('a3'); await click('Show e5 on the board');
  expect(screen.getByTestId('mistake-reply').textContent).not.toContain(' e4');
});
it('never shows a late answer on the next puzzle', async () => {
  const done: Array<(v: never) => void> = [];
  vi.mocked(api.explainMistake).mockImplementation(() => new Promise((r) => done.push(r as never)));
  await open(p('one'), p('two')); await play('a3'); await click(/next puzzle/i);
  await act(async () => done[0]({ reply: ['d6'], idea: missedIdea } as never));
  expect(document.body.textContent).not.toContain('d6'); await play('h3');
  expect(document.body.textContent).toContain('Looking for a strong answer to h3');
  await act(async () => done[1]({ reply: ['c6'], idea: null } as never));
  expect(document.body.textContent).toContain('A strong answer to h3 is c6');
});
it('asks for the newest miss once the one before has been answered, and shows only that', async () => {
  const done: Array<(v: never) => void> = [];
  vi.mocked(api.explainMistake).mockImplementation(() => new Promise((r) => done.push(r as never)));
  await open(p('one')); await play('a3'); await click(/try again/i); await play('b3'); await click(/try again/i); await play('h3');
  expect(done).toHaveLength(1);
  await act(async () => done[0]({ reply: ['d6'], idea: null } as never));
  expect(document.body.textContent).not.toContain('d6');
  expect(vi.mocked(api.explainMistake).mock.lastCall).toEqual([START, 'h3']);
  await act(async () => done[1]({ reply: ['c6'], idea: null } as never));
  expect(document.body.textContent).toContain('A strong answer to h3 is c6');
});
it('asks one at a time however fast the misses come', async () => {
  vi.mocked(api.explainMistake).mockImplementation(() => new Promise(() => {}));
  await open(p('one')); for (const m of ['a3', 'h3', 'a3', 'b3', 'g3']) { await play(m); await click(/try again/i); }
  expect(vi.mocked(api.explainMistake).mock.calls.length).toBe(1);
});
it('asks one at a time without Try again too', async () => {
  vi.mocked(api.explainMistake).mockImplementation(() => new Promise(() => {}));
  await open(p('one')); for (const m of ['a3', 'h3', 'a3', 'b3', 'g3']) await play(m);
  expect(vi.mocked(api.explainMistake).mock.calls.length).toBe(1);
});
it('keeps the missed idea back: it waits for the solve, and is gone in Play again', async () => {
  vi.mocked(api.explainMistake).mockResolvedValue({ reply: [], idea: missedIdea });
  await open(p('one')); await play('a3'); expect(document.body.textContent).not.toContain('could be taken');
  await click(/try again/i); expect(document.body.textContent).not.toContain('could be taken');
  await play('e4'); await waitFor(() => expect(document.body.textContent).toContain('The knight on e4 could be taken: e4 wins it.'));
  await click(/play again/i); expect(document.body.textContent).not.toContain('could be taken');
});
it('explains your game\'s move, and gives its board back', async () => {
  await open(p('one', { movesPlayed: [{ move: 'a3', timesPlayed: 1, averageLoss: 1 }] })); await play('a3');
  const after = pos(); await click('Show e5 on the board'); const shown = pos(); await click('Back to the puzzle');
  expect(pos()).toBe(after); expect(shown).toMatch(/4p3\/8\/P7/);
  await act(async () => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); }); expect(pos()).toBe(START); expect(screen.queryByTestId('mistake-reply')).toBeNull();
});
it('takes no arrow keys while a reply is shown', async () => {
  await open(p('one', { movesPlayed: [{ move: 'a3', timesPlayed: 1, averageLoss: 1 }] })); await play('a3');
  const after = pos(); await click('Show e5 on the board');
  await act(async () => { fireEvent.keyDown(window, { key: 'ArrowLeft' }); fireEvent.keyDown(window, { key: 'ArrowRight' }); });
  await click('Back to the puzzle'); expect(pos()).toBe(after);
});
it('keeps the verdict when a hint is taken during a preview', async () => {
  await open(p('one')); await play('a3'); await click('Show e5 on the board');
  await click(/hint/i); await click('Back to the puzzle'); expect(screen.getByTestId('practice-board-area')).toHaveAttribute('data-feedback-status', 'INCORRECT');
});
it('asks again for the same miss after a failed request', async () => {
  vi.mocked(api.explainMistake).mockResolvedValueOnce(null);
  await open(p('one')); await play('a3'); expect(screen.queryByTestId('mistake-reply')).toBeNull();
  await click(/try again/i); await play('a3'); expect(screen.queryByTestId('mistake-reply')).not.toBeNull();
});
it('keeps the focus in the panel after Show', async () => {
  await open(p('one')); await play('a3'); const b = screen.getByRole('button', { name: 'Show e5 on the board' }); b.focus(); await click('Show e5 on the board');
  expect(document.activeElement).not.toBe(document.body);
});
it('takes no move while a reply is shown', async () => {
  await open(p('one')); await play('a3'); await click('Show e5 on the board'); const shown = pos();
  await play('h3'); expect(pos()).toBe(shown); expect(api.evaluateMove).toHaveBeenCalledTimes(1);
});
it('says nothing extra after the solve when the idea was already told', async () => {
  vi.mocked(api.explainMistake).mockResolvedValue({ reply: ['e5'], idea: { ...missedIdea, kind: 'MOVED_INTO_CAPTURE', revealsBestMove: false } });
  await open(p('one')); await play('a3'); expect(document.body.textContent).toContain('Your knight on e4 can be taken');
  await click(/try again/i); await play('e4'); await waitFor(() => expect(screen.getByRole('button', { name: /play again/i })).toBeInTheDocument());
  expect(document.body.textContent).not.toContain('can be taken');
});
it('asks nothing in the public demo', async () => {
  demo.on = true;
  await open(p('one')); await play('a3');
  expect(api.explainMistake).not.toHaveBeenCalled();
});
it('keeps a line in which only the opponent plays a move called like the answer', async () => {
  vi.mocked(api.explainMistake).mockResolvedValue({ reply: ['e5', 'a4', 'e4', 'd4'], idea: null });
  await open(p('one')); await play('a3'); await click('Show e5 on the board');
  expect(screen.getByTestId('mistake-reply').textContent).toMatch(/e5.*a4.*e4.*d4/);
});
it('stops the line before an accepted move too, whatever sign it carries', async () => {
  vi.mocked(api.explainMistake).mockResolvedValue({ reply: ['e5', 'd4+', 'd5'], idea: null });
  await open(p('one', { acceptableMoves: [{ move: 'd4', evalCp: 20, evalLoss: 0.1 }] })); await play('a3'); await click('Show e5 on the board');
  expect(screen.getByTestId('mistake-reply').textContent).not.toContain('d4');
});
it('leaves the board to exploration', async () => {
  await open(p('one', { movesPlayed: [{ move: 'a3', timesPlayed: 1, averageLoss: 1 }] })); await play('a3');
  expect(screen.getByTestId('mistake-reply')).toBeInTheDocument();
  await click(/explor/i); expect(screen.queryByTestId('mistake-reply')).toBeNull();
});
