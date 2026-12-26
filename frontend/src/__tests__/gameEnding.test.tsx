import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PracticePuzzlesView } from '../components/PracticePuzzlesView';
import * as api from '../services/api';
import type { Puzzle } from '../types/puzzle';
import { gameEndingAt } from '../utils/gameEnding';

const MOVES: Array<[string, string]> = [['a1', 'a8']];
vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: { onPieceDrop?: (move: { sourceSquare: string; targetSquare: string }) => boolean } }) => (
    <div>
      {MOVES.map(([from, to]) => (
        <button key={from + to} onClick={() => options.onPieceDrop?.({ sourceSquare: from, targetSquare: to })}>{`${from}${to}`}</button>
      ))}
    </div>
  ),
}));
vi.mock('../services/soundService', () => ({
  playSound: vi.fn(), soundService: { playSound: vi.fn(), isSoundEnabled: vi.fn(() => true) },
}));
vi.mock('../services/api', async () => ({
  ...await vi.importActual<typeof import('../services/api')>('../services/api'),
  fetchPuzzles: vi.fn(), fetchClusterFreshness: vi.fn(), fetchPuzzleAttemptCount: vi.fn(), recordPuzzleEvent: vi.fn(),
  submitTrainingAttempt: vi.fn(), fetchPuzzleContinuation: vi.fn(), evaluateMove: vi.fn(),
}));

const MATE_IN_ONE = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
const MATED = 'R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 1 1';
const mate: Puzzle = {
  puzzleId: 'mate', positionId: 'mate', fen: MATE_IN_ONE, playerColor: 'WHITE', targetMove: 'Ra8#', openingTitle: 'Mate',
  acceptableMoves: [], movesPlayed: [], priority: 1, timesReached: 2, mistakeCount: 1, mistakeRate: 50,
};
const gate = Promise.resolve(true);
const open = async (puzzle: Puzzle) => {
  vi.mocked(api.fetchPuzzles).mockResolvedValue([puzzle]);
  render(
    <PracticePuzzlesView
      sessionStatus="authenticated" sessionUserId="u" activeAccountId="a" activeUsername="player"
      sessionGatePromise={gate} sessionGateOpen onNavigateTab={vi.fn()}
    />
  );
  await screen.findByTestId('practice-board-area');
};
const board = () => screen.getByTestId('practice-board-area');

describe('a line that ends the game', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue({ built: true, completedAt: '2026-11-30T12:00:00Z', newGames: 0, types: {}, interrupted: false });
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 0, failedCount: 0 });
    vi.mocked(api.recordPuzzleEvent).mockResolvedValue(undefined);
    vi.mocked(api.submitTrainingAttempt).mockImplementation(async (payload) => ({ ...payload, recordedAt: '2026-12-04T00:00:00Z' }));
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => ({
      fen, move, bestMove: move, bestEvalCp: 9990, evalCp: 9990, evalLoss: 0, maxEvalLoss: 0.8, threshold: 0.8, acceptable: true,
    }));
  });
  afterEach(cleanup);

  it('names the ending, and only while there is one', () => {
    expect(gameEndingAt(MATED)).toBe('Checkmate');
    expect(gameEndingAt('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')).toBe('Stalemate');
    expect(gameEndingAt('7k/8/6K1/8/8/8/8/8 b - - 0 1')).toBe('Draw');
    expect(gameEndingAt(MATE_IN_ONE)).toBeNull();
    expect(gameEndingAt(undefined)).toBeNull();
  });

  it('offers no way to play on from a solved checkmate', async () => {
    await open(mate);
    fireEvent.click(screen.getByText('a1a8'));
    await waitFor(() => expect(board()).toHaveAttribute('data-feedback-status', 'CORRECT'));
    expect(screen.getByTestId('puzzle-locked-notice')).toHaveTextContent('Checkmate. The game is over, so there is nothing left to play.');
    expect(screen.queryByRole('button', { name: /Continue Exploration/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Train Blindfold/ })).not.toBeInTheDocument();
  });
});
