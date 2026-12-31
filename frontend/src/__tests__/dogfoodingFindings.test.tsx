import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { PracticePuzzlesView, type PracticePuzzlesViewHandle } from '../components/PracticePuzzlesView';
import { WeaknessClusterCard } from '../components/WeaknessClusterCard';
import * as api from '../services/api';
import type { Puzzle } from '../types/puzzle';
import { continuationService, moveEvaluationService } from '../services/continuationService';

let drop: (from: string, to: string) => boolean;
vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: { onPieceDrop: (a: { sourceSquare: string; targetSquare: string }) => boolean } }) => {
    drop = (sourceSquare, targetSquare) => options.onPieceDrop({ sourceSquare, targetSquare });
    return <div />;
  },
}));
vi.mock('../services/soundService', () => ({
  playSound: vi.fn(),
  soundService: { playSound: vi.fn(), isSoundEnabled: vi.fn(() => true), toggleSound: vi.fn() },
}));
vi.mock('../services/api', async () => ({
  ...(await vi.importActual<typeof import('../services/api')>('../services/api')),
  fetchPuzzles: vi.fn(),
  fetchPuzzleContinuation: vi.fn(),
  evaluateMove: vi.fn(),
  explainMistake: vi.fn(),
  fetchAttemptCountByFen: vi.fn(),
  submitTrainingAttempt: vi.fn(),
}));

const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
const gate = Promise.resolve(true);
const play = (from: string, to: string) => act(async () => { drop(from, to); });
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const key = (name: string) => act(async () => { fireEvent.keyDown(window, { key: name }); });
const bar = () => screen.getByTestId('eval-bar').textContent;
const boardFen = () => document.querySelector('[data-board-fen]')?.getAttribute('data-board-fen');
const after = (fen: string, ...moves: string[]) => {
  const game = new Chess(fen);
  moves.forEach((move) => game.move(move));
  return game.fen();
};

const verdict = (over: Partial<api.MoveEvaluationResponse>): api.MoveEvaluationResponse => ({
  fen: '', move: '', bestMove: '', bestEvalCp: 0, evalCp: 0, evalLoss: 0, maxEvalLoss: 0.8, threshold: 0.8, acceptable: true, ...over,
});
/** The engine's candidates in `fen`: `line` is what is forced after the first of them. */
const candidate = (fen: string, move: string, evalCp: number, line: string[] = []): api.ContinuationCandidate => ({
  move, resultingFen: after(fen, move), providerType: 'ENGINE', evalCp, evalLoss: 0, continuationSanMoves: line, pliesResolved: line.length,
});

const view = (hidden: boolean) => (
  <PracticePuzzlesView
    hidden={hidden} actionsRef={actionsRef} sessionStatus="authenticated" sessionUserId="user-1" activeAccountId="account-1"
    activeUsername="tester" sessionGatePromise={gate} sessionGateOpen onNavigateTab={vi.fn()} onFindSimilar={vi.fn()}
  />
);
async function open(fen: string, stored?: Puzzle) {
  const { rerender } = render(view(false));
  await act(async () => {
    if (stored) actionsRef.current?.selectPracticeFromLibrary(stored, [stored], 'weaknesses');
    else actionsRef.current?.explorePosition({ fen, sanHistory: [] });
  });
  return rerender;
}

beforeEach(() => {
  vi.clearAllMocks();
  continuationService.clear();
  moveEvaluationService.clear();
  vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
  vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
  vi.mocked(api.explainMistake).mockResolvedValue(null);
  vi.mocked(api.fetchAttemptCountByFen).mockResolvedValue({ solvedCount: 0, failedCount: 0 });
});
afterEach(cleanup);

/** The position reported in F220, with Black to move. */
const REPORTED = 'r2qr1k1/1bp2pb1/p2p1np1/2nPp2p/2P1P2P/2N1BP1N/PP1QB1P1/2KR3R b - - 1 14';
const stored = (averageLoss: number, evalCp = 50): Puzzle => ({
  puzzleId: 's', fen: REPORTED, playerColor: 'BLACK', targetMove: 'Qe7', openingTitle: 'Stored', acceptableMoves: [], evalCp,
  movesPlayed: [{ move: 'Bc8', timesPlayed: 1, averageLoss } as Puzzle['movesPlayed'][number]],
  priority: 1, timesReached: 1, mistakeCount: 1, mistakeRate: 100,
});

describe('the evaluation of a position nobody has scored (F220)', () => {
  // The reported position with Black to move, and its mirror image with White to move.
  const BLACK = REPORTED;
  const WHITE = '2kr3r/pp1qb1p1/2n1bp1n/2p1p2p/2NpP2P/P2P1NP1/1BP2PB1/R2QR1K1 w - - 1 14';

  it.each([
    ['Black', BLACK, 'Bc8', ['b7', 'c8'], ['b4', 'Ncd7', 'Bd3'], '+4.16'],
    ['White', WHITE, 'Bc1', ['b2', 'c1'], ['b5', 'Ncd2', 'Bd6'], '-4.16'],
  ] as const)('is the engine\'s through every step and replay, for %s', async (_, fen, move, [from, to], [reply, ...line], shown) => {
    const answered = after(fen, move, reply);
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation(async (asked) => ({
      fen: asked, requestedMode: 'ENGINE', effectiveProvider: 'ENGINE',
      candidates: asked === after(fen, move) ? [candidate(asked, reply, 416, line)] : [],
    }));
    const answer = async () => {
      await play(from, to);
      await waitFor(() => expect(boardFen()).toBe(answered));
      expect(bar()).toBe(shown);
    };
    vi.mocked(api.evaluateMove).mockResolvedValue(verdict({ fen, move, bestMove: 'Qe7', bestEvalCp: -341, evalCp: -416, evalLoss: 0.75 }));
    await open(fen);
    expect(bar()).toBe('N/A');
    await answer();
    await key('ArrowLeft');
    expect(bar()).toBe('N/A');
    await key('ArrowRight');
    expect(bar()).toBe(shown);
    await click(/Reset/);
    expect(bar()).toBe('N/A');
    // It was 0.35 pawns for the player less the move's loss: +0.40 for Black here.
    await answer();
    await key('ArrowLeft');
    await key('ArrowRight');
    expect(bar()).toBe(shown);
  });

  it('takes a stored loss off the score only where it is a difference of scores', async () => {
    await open(BLACK, stored(2));
    expect(bar()).toBe('-0.50');
    await play('b7', 'c8');
    expect(bar()).toBe('+1.50');
    cleanup();
    // Fifteen pawns stands for "lets a mate in one in", twelve for a longer one: no score is fifteen pawns away.
    await open(BLACK, stored(15));
    await play('b7', 'c8');
    expect(bar()).toBe('N/A');
    cleanup();
    // While still winning by ten pawns a loss is capped, so nothing is known of the score after it.
    await open(BLACK, stored(0.5, 1500));
    await play('b7', 'c8');
    expect(bar()).toBe('N/A');
  });

  it('is the one of the position on the board after free moves and a step back over two of them', async () => {
    await open(BLACK, stored(2));
    await play('b7', 'c8');
    await play('b2', 'b4');
    expect(bar()).toBe('N/A');
    await key('ArrowLeft');
    expect(boardFen()).toBe(BLACK);
    expect(bar()).toBe('-0.50');
    expect(screen.queryByText(/You played this in your game/)).not.toBeInTheDocument();
  });
});

describe('the evaluation bar never keeps the number of another position (F220)', () => {
  const FEN = REPORTED;
  const SECOND = after(FEN, 'Bc8', 'b4');

  /** Bc8 is right and b4 answers it; Ncd7 is then asked for. */
  async function openLine(second: () => Promise<api.MoveEvaluationResponse>) {
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation(async (asked) => ({
      fen: asked, requestedMode: 'ENGINE', effectiveProvider: 'ENGINE',
      candidates: asked === after(FEN, 'Bc8') ? [candidate(asked, 'b4', 416, ['Ncd7', 'Bd3'])] : [],
    }));
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) =>
      fen === FEN ? verdict({ fen, move, bestMove: 'Bc8', evalCp: -416 }) : second());
    await open(FEN);
    await play('b7', 'c8');
    await waitFor(() => expect(boardFen()).toBe(SECOND));
    expect(bar()).toBe('+4.16');
    await play('c5', 'd7');
  }

  it('when stepping back through a solved line in exploration', async () => {
    await openLine(async () => verdict({ fen: SECOND, move: 'Ncd7', bestMove: 'Ncd7', evalCp: 200 }));
    await screen.findByText('Puzzle Solved! 🎉');
    expect(bar()).toBe('-2.00');
    await click(/Continue Exploration/);
    expect(bar()).toBe('-2.00');
    await key('ArrowLeft');
    expect(boardFen()).toBe(SECOND);
    expect(bar()).toBe('+4.16');
    await key('ArrowLeft');
    expect(bar()).toBe('N/A');
    await key('ArrowLeft');
    expect(boardFen()).toBe(FEN);
    expect(bar()).toBe('N/A');
  });

  it.each([
    ['could not be scored', async () => verdict({ fen: SECOND, move: 'Ncd7', evalCp: null })],
    ['failed to be judged', async () => { throw new Error('down'); }],
  ])('after a later move that %s', async (_, second) => {
    await openLine(second);
    await waitFor(() => expect(bar()).toBe('N/A'));
    await key('ArrowLeft');
    expect(boardFen()).toBe(SECOND);
    expect(bar()).toBe('+4.16');
  });

  it('while a line is played blindfold', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation(async (asked) => ({
      fen: asked, requestedMode: 'ENGINE', effectiveProvider: 'ENGINE',
      candidates: asked === after(FEN, 'Bc8') ? [candidate(asked, 'b4', 150)] : [],
    }));
    await open(FEN, stored(2));
    await play('b7', 'c8');
    expect(bar()).toBe('+1.50');
    await click(/Train Blindfold/);
    await waitFor(() => expect(boardFen()).toBe(SECOND));
    expect(bar()).toBe('N/A');
  });

  it.each([
    ['cannot be scored', { evalCp: null }],
    ['is refused', { evalCp: -700, evalLoss: 7, acceptable: false }],
  ])('and the start keeps its own when a first move, asked about again, %s', async (_, second) => {
    vi.mocked(api.evaluateMove).mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(verdict({ fen: FEN, move: 'Kh8', bestMove: 'Qe7', ...second }));
    await open(FEN, stored(2));
    await play('g8', 'h8');
    await waitFor(() => expect(bar()).toBe('N/A'));
    await click(/Retry evaluation/);
    await waitFor(() => expect(bar()).toBe('-0.50'));
  });

  it('and a miss is not explored from another position after stepping back blindfold', async () => {
    await openLine(async () => verdict({ fen: SECOND, move: 'Ncd7', bestMove: 'Qe7', evalCp: -700, evalLoss: 7, acceptable: false }));
    expect(await screen.findByRole('button', { name: /Explore this decision/ })).toBeInTheDocument();
    await click(/Train Blindfold/);
    expect(screen.getByRole('button', { name: /Explore this decision/ })).toBeInTheDocument();
    await key('ArrowLeft');
    await key('ArrowLeft');
    await key('ArrowLeft');
    expect(boardFen()).toBe(FEN);
    expect(bar()).toBe('N/A');
    expect(screen.queryByRole('button', { name: /Explore this decision/ })).not.toBeInTheDocument();
    // The way out of blindfold stays.
    await click(/Reveal board/);
    expect(screen.queryByLabelText('Move notation')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Explore this decision/ })).not.toBeInTheDocument();
  });

  it('and the same miss, played again once the board is revealed, is judged again', async () => {
    await openLine(async () => verdict({ fen: SECOND, move: 'Ncd7', bestMove: 'Qe7', evalCp: -700, evalLoss: 7, acceptable: false }));
    await screen.findByRole('button', { name: /Explore this decision/ });
    await click(/Train Blindfold/);
    while (boardFen() !== SECOND) await key('ArrowLeft');
    await click(/Reveal board/);
    expect(bar()).toBe('+4.16');
    await play('c5', 'd7');
    await waitFor(() => expect(bar()).toBe('+7.00'));
    expect(screen.getByRole('button', { name: /Explore this decision/ })).toBeInTheDocument();
  });

  it('and moves away from the position being asked are no answers, after stepping back to a move that failed to be scored', async () => {
    vi.mocked(api.evaluateMove).mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(verdict({ fen: FEN, move: 'Na4', bestMove: 'Na4', evalCp: -300, evalLoss: 0 }));
    await open(FEN, stored(2));
    await play('g8', 'h8');
    await waitFor(() => expect(bar()).toBe('N/A'));
    await key('ArrowLeft');
    await key('ArrowRight');
    expect(boardFen()).toBe(after(FEN, 'Kh8'));
    await play('c3', 'a4');
    expect(boardFen()).toBe(after(FEN, 'Kh8', 'Na4'));
    expect(bar()).toBe('N/A');
    await play('f6', 'h7');
    expect(boardFen()).toBe(after(FEN, 'Kh8', 'Na4', 'Nh7'));
    expect(bar()).toBe('N/A');
    // Stepping back to a position of that free play does not make it the one being asked.
    await key('ArrowLeft');
    await play('f6', 'h7');
    expect(bar()).toBe('N/A');
    expect(api.evaluateMove).toHaveBeenCalledTimes(1);
    expect(api.submitTrainingAttempt).not.toHaveBeenCalled();
  });

  it('nor after a blindfold move, when the board is revealed before the reply', async () => {
    await openLine(async () => verdict({ fen: SECOND, move: 'Ncd7', bestMove: 'Qe7', evalCp: -700, evalLoss: 7, acceptable: false }));
    await screen.findByRole('button', { name: /Explore this decision/ });
    await click(/Train Blindfold/);
    while (boardFen() !== SECOND) await key('ArrowLeft');
    vi.mocked(api.fetchPuzzleContinuation).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => verdict({ fen, move, bestMove: move, evalCp: -300, evalLoss: 0 }));
    fireEvent.change(screen.getByLabelText('Move notation'), { target: { value: 'Kh8' } });
    await act(async () => { fireEvent.submit(screen.getByLabelText('Move notation').closest('form')!); });
    await waitFor(() => expect(boardFen()).toBe(after(SECOND, 'Kh8')));
    await click(/Reveal board/);
    const asked = vi.mocked(api.evaluateMove).mock.calls.length;
    await play('c3', 'a4');
    expect(boardFen()).toBe(after(SECOND, 'Kh8', 'Na4'));
    expect(bar()).toBe('N/A');
    await play('f6', 'h7');
    expect(boardFen()).toBe(after(SECOND, 'Kh8', 'Na4', 'Nh7'));
    expect(bar()).toBe('N/A');
    expect(api.evaluateMove).toHaveBeenCalledTimes(asked);
  });

  it('nor after going on from the reply to a blindfold move', async () => {
    await openLine(async () => verdict({ fen: SECOND, move: 'Ncd7', bestMove: 'Qe7', evalCp: -700, evalLoss: 7, acceptable: false }));
    await screen.findByRole('button', { name: /Explore this decision/ });
    await click(/Train Blindfold/);
    while (boardFen() !== SECOND) await key('ArrowLeft');
    const replied = after(SECOND, 'Kf8', 'b5');
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation(async (asked) => ({
      fen: asked, requestedMode: 'ENGINE', effectiveProvider: 'ENGINE',
      candidates: asked === after(SECOND, 'Kf8') ? [candidate(asked, 'b5', 100)] : [],
    }));
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => verdict({ fen, move, bestMove: move, evalCp: -300, evalLoss: 0 }));
    fireEvent.change(screen.getByLabelText('Move notation'), { target: { value: 'Kf8' } });
    await act(async () => { fireEvent.submit(screen.getByLabelText('Move notation').closest('form')!); });
    await waitFor(() => expect(boardFen()).toBe(replied));
    await click(/Reveal board/);
    const asked = vi.mocked(api.evaluateMove).mock.calls.length;
    await play('c7', 'c6');
    expect(boardFen()).toBe(after(replied, 'c6'));
    expect(bar()).toBe('N/A');
    expect(api.evaluateMove).toHaveBeenCalledTimes(asked);
  });

  it('and free play after a miss gets no hint and no count of moves left from the position before it', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation(async (asked) => ({
      fen: asked, requestedMode: 'ENGINE', effectiveProvider: 'ENGINE', candidates: asked === FEN ? [candidate(asked, 'Qe7', -50)] : [],
    }));
    await open(FEN, stored(2));
    await waitFor(() => expect(screen.getByTestId('moves-left')).toHaveTextContent('1 move left'));
    expect(screen.getByRole('button', { name: /Hint/ })).toBeEnabled();
    await play('b7', 'c8');
    expect(screen.getByTestId('moves-left')).toHaveTextContent('1 move left');
    await play('b2', 'b4');
    expect(boardFen()).toBe(SECOND);
    expect(screen.getByRole('button', { name: /Hint/ })).toBeDisabled();
    expect(screen.queryByTestId('moves-left')).not.toBeInTheDocument();
  });

  it('and the position after a first miss does not get the number of the start when it is played blindfold', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockReturnValue(new Promise(() => {}));
    vi.mocked(api.evaluateMove).mockResolvedValue(verdict({ fen: FEN, move: 'Kh8', bestMove: 'Qe7', evalCp: -700, evalLoss: 7, acceptable: false }));
    await open(FEN, stored(2));
    expect(bar()).toBe('-0.50');
    await play('g8', 'h8');
    await click(/Train Blindfold/);
    expect(boardFen()).toBe(after(FEN, 'Kh8'));
    expect(bar()).toBe('N/A');
  });

  it('and Try again brings back what the engine said, for the same move', async () => {
    vi.mocked(api.evaluateMove).mockResolvedValue(verdict({ fen: FEN, move: 'Bc8', bestMove: 'Qe7', evalCp: -416, evalLoss: 0.75 }));
    await open(FEN);
    await play('b7', 'c8');
    expect(bar()).toBe('+4.16');
    await click(/Play again/);
    expect(bar()).toBe('N/A');
    await play('b7', 'c8');
    expect(bar()).toBe('+4.16');
    expect(api.evaluateMove).toHaveBeenCalledTimes(1);
  });
});

describe('Punish it: the mate an explored blunder allows (F225)', () => {
  // White walks to g1 and the two rooks mate: 1...Rb2 2.Kf1 Ra1#.
  const START = '6k1/8/8/8/r7/1r6/8/7K w - - 0 1';
  const BLUNDER = after(START, 'Kg1');
  const REPLY = after(BLUNDER, 'Rb2', 'Kf1');
  let mateSeen: number;

  beforeEach(() => {
    mateSeen = 9980;
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => {
      if (fen === START) return verdict({ fen, move, bestMove: 'Kh2', bestEvalCp: 0, evalCp: -mateSeen, evalLoss: 9, acceptable: false });
      const mates = move === 'Rb2' || move === 'Ra1#';
      // Still winning by eleven pawns: right in any other puzzle, but the mate is gone.
      return verdict({ fen, move, bestMove: fen === BLUNDER ? 'Rb2' : 'Ra1#', bestEvalCp: 9980, evalCp: mates ? 9980 : 1100, evalLoss: mates ? 0 : 0.5 });
    });
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation(async (fen) => {
      const answers: Record<string, api.ContinuationCandidate> = {
        [BLUNDER]: candidate(BLUNDER, 'Rb2', mateSeen),
        [after(BLUNDER, 'Rb2')]: candidate(after(BLUNDER, 'Rb2'), 'Kf1', -9990),
        [REPLY]: candidate(REPLY, 'Ra1#', 9990),
      };
      return { fen, requestedMode: 'ENGINE', effectiveProvider: 'ENGINE', candidates: answers[fen] ? [answers[fen]] : [] };
    });
  });

  async function exploreBlunder() {
    vi.mocked(api.evaluateMove).mockImplementationOnce(async (fen, move) => verdict({ fen, move, bestMove: 'Kh2', evalCp: 0 }));
    await open(START);
    await exploreFromStart();
  }

  async function exploreFromStart() {
    await play('h1', 'h2');
    await screen.findByText('Puzzle Solved! 🎉');
    await click(/Continue Exploration/);
    await key('ArrowLeft');
    await play('h1', 'g1');
    await screen.findByText(/Blunder\./);
  }

  it('opens the position for the other side, without the answer, and ends only on checkmate', async () => {
    await exploreBlunder();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    await click('Punish it');
    expect(boardFen()).toBe(BLUNDER);
    expect(screen.getByText("Find Black's forced checkmate after Kg1.")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('Rb2');
    expect(await screen.findByText('2 moves left')).toBeInTheDocument();

    await play('b3', 'b2');
    await waitFor(() => expect(boardFen()).toBe(REPLY));
    expect(screen.queryByText('Puzzle Solved! 🎉')).not.toBeInTheDocument();
    expect(await screen.findByText('1 move left')).toBeInTheDocument();
    await play('a4', 'a1');
    expect(await screen.findByText('Puzzle Solved! 🎉')).toBeInTheDocument();
    expect(bar()).toContain('0-1');

    await click(/Back to your exploration/);
    expect(boardFen()).toBe(BLUNDER);
    await click('Try again');
    expect(boardFen()).toBe(START);
  });

  it('keeps the exploration while another page is open', async () => {
    window.history.replaceState({}, '', '#puzzles');
    const rerender = await open(START);
    vi.mocked(api.evaluateMove).mockImplementationOnce(async (fen, move) => verdict({ fen, move, bestMove: 'Kh2', evalCp: 0 }));
    await exploreFromStart();
    await click('Punish it');
    const entry = window.history.state;
    // A reload returns to where the exploration began, not to the punished position.
    expect(new URLSearchParams(window.location.hash.split('?')[1]).get('fen')).toBe(START);
    await act(async () => { actionsRef.current?.showQueue('import'); });
    window.history.pushState({}, '', '#import');
    rerender(view(true));
    window.history.replaceState(entry, '', '#puzzles');
    rerender(view(false));
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate', { state: entry })); });
    expect(boardFen()).toBe(BLUNDER);
    await click(/Back to your exploration/);
    expect(boardFen()).toBe(BLUNDER);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    window.history.replaceState({}, '', '/');
  });

  it('says that it is counting until the moves left are known', async () => {
    await exploreBlunder();
    let answer: () => void = () => {};
    const waiting = new Promise<void>((resolve) => { answer = resolve; });
    const known = vi.mocked(api.fetchPuzzleContinuation).getMockImplementation()!;
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation(async (...asked) => { await waiting; return known(...asked); });
    continuationService.clear();
    await click('Punish it');
    expect(screen.getByTestId('moves-left')).toHaveTextContent('Counting…');
    await act(async () => answer());
    await waitFor(() => expect(screen.getByTestId('moves-left')).toHaveTextContent('2 moves left'));
  });

  it('refuses a move that only keeps a winning position', async () => {
    await exploreBlunder();
    await click('Punish it');
    await play('b3', 'c3');
    expect(await screen.findByText(/It misses a forced mate\./)).toBeInTheDocument();
  });

  it('asks again when the reply could not be found, instead of calling it solved', async () => {
    await exploreBlunder();
    await click('Punish it');
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    continuationService.clear();
    await play('b3', 'b2');
    expect(await screen.findByText('ChessProbe could not find the reply.')).toBeInTheDocument();
    expect(screen.queryByText('Puzzle Solved! 🎉')).not.toBeInTheDocument();
  });

  it('is not offered without a mate, or for one longer than five moves', async () => {
    mateSeen = 900;
    await exploreBlunder();
    expect(screen.queryByRole('button', { name: 'Punish it' })).not.toBeInTheDocument();
    cleanup();
    continuationService.clear();
    moveEvaluationService.clear();
    mateSeen = 9940;
    await exploreBlunder();
    expect(screen.queryByRole('button', { name: 'Punish it' })).not.toBeInTheDocument();
  });

  it('is not offered when the second search does not see the mate', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockImplementation(async (fen) => ({
      fen, requestedMode: 'ENGINE', effectiveProvider: 'ENGINE', candidates: fen === BLUNDER ? [candidate(fen, 'Rb2', 1500)] : [],
    }));
    await exploreBlunder();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Punish it' })).not.toBeInTheDocument();
  });
});

describe('how much of a weakness has been checked (F223)', () => {
  const card = (over: Partial<api.RecurringWeaknessResponse>) => {
    cleanup();
    render(
      <WeaknessClusterCard
        cluster={{
          clusterId: 'c', clusterType: 'DYNAMIC', representativeFen: '4k3/8/8/8/8/8/8/4K3 w - - 0 1', memberPositionCount: 39,
          classification: 'RECURRING_WEAKNESS', mistakePositionCount: 11, playedWellPositionCount: 28, unevaluatedPositionCount: 0,
          pendingPositionCount: 0, mistakeGamesCount: 7, mistakePositionPercentage: 28.2, playablePositionCount: 0, ...over,
        } as api.RecurringWeaknessResponse}
        outdated={false} canAnalyse isStartingPractice={false} onSeeVariations={vi.fn()} onPractice={vi.fn()}
      />,
    );
  };

  it('says that every position was checked, that some wait, or that the engine could not score some', () => {
    card({});
    expect(screen.getByText('Mistakes in 28% of the 39 positions checked, from 7 games')).toBeInTheDocument();
    expect(screen.getByText('All 39 positions checked.')).toBeInTheDocument();
    card({ playedWellPositionCount: 25, unevaluatedPositionCount: 3, pendingPositionCount: 3 });
    expect(screen.getByText('Still checking: 3 positions left')).toBeInTheDocument();
    expect(screen.queryByText(/All 39/)).not.toBeInTheDocument();
    card({ playedWellPositionCount: 27, unevaluatedPositionCount: 1 });
    expect(screen.getByText('38 of 39 positions checked; the engine could not score the moves in 1.')).toBeInTheDocument();
  });

  it('tells a finished check with too little evidence from an unfinished one', () => {
    card({ classification: 'INSUFFICIENT_EVIDENCE', mistakePositionCount: 6, playedWellPositionCount: 33, mistakeGamesCount: 5, mistakePositionPercentage: null });
    expect(screen.getByText('All 39 positions checked.')).toBeInTheDocument();
    expect(screen.getByText('Not enough evidence: 6 mistake positions in 5 games. A weakness needs 10 in 2 or more games.')).toBeInTheDocument();
    card({ classification: 'EVALUATION_INCOMPLETE', mistakePositionCount: 6, pendingPositionCount: 9, mistakePositionPercentage: null });
    expect(screen.getByText('Still checking: 9 positions left')).toBeInTheDocument();
    expect(screen.queryByText(/Not enough evidence/)).not.toBeInTheDocument();
  });
});
