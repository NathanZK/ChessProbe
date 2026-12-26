import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChessBoardArea } from '../components/ChessBoardArea';
import { PuzzleFeedbackPanel } from '../components/PuzzleFeedbackPanel';
import { useLineExploration } from '../hooks/useLineExploration';
import { moveEvaluationService } from '../services/continuationService';
import type { Puzzle } from '../types/puzzle';

let board: { position: string; allowDragging: boolean; onPieceDrop: (a: object) => boolean; onSquareClick: (a: object) => void; squareStyles: object };
vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: typeof board }) => {
    board = options;
    return <div />;
  },
}));
vi.mock('../services/soundService', () => ({ playSound: vi.fn(), soundService: { playSound: vi.fn(), isSoundEnabled: () => false } }));
vi.mock('../services/continuationService', async (original) => ({
  ...(await original<typeof import('../services/continuationService')>()),
  moveEvaluationService: { evaluateMove: vi.fn() },
}));
vi.mock('../hooks/usePuzzleContinuation', () => ({
  usePuzzleContinuation: () => ({ selectedCandidate: null, candidates: [], loading: false, response: null, error: null }),
}));

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const PUZZLE: Puzzle = {
  puzzleId: 'p', fen: START, playerColor: 'WHITE', targetMove: 'd4', openingTitle: 'Test', acceptableMoves: [],
  movesPlayed: [], priority: 1, timesReached: 1, mistakeCount: 1, mistakeRate: 100,
};

const exploring = (over: Partial<React.ComponentProps<typeof ChessBoardArea>> = {}) => (
  <ChessBoardArea
    initialFen={START} playerColor="WHITE" targetMove="d4" acceptableMoves={[]} movesPlayed={[]}
    onMoveAttempt={vi.fn()} isExplorationActive {...over}
  />
);
const drop = async (from: string, to: string) => {
  let accepted = false;
  await act(async () => { accepted = board.onPieceDrop({ sourceSquare: from, targetSquare: to }); });
  return accepted;
};

beforeEach(() => vi.mocked(moveEvaluationService.evaluateMove).mockReset());
afterEach(cleanup);

describe('which moves an exploration board takes', () => {
  it.each([
    ['Challenge Mode', { explorationPlayMode: 'CHALLENGE' as const }],
    ['a held mistake', { explorationPlayMode: 'BOTH_SIDES' as const, isMoveHeld: true }],
    ['the opponent to move vs ChessProbe', { explorationPlayMode: 'CHESSPROBE' as const, playerColor: 'BLACK' as const }],
  ])('takes none by drag or click: %s', async (_, props) => {
    render(exploring(props));
    expect(await drop('e2', 'e4')).toBe(false);
    act(() => board.onSquareClick({ square: 'e2' }));
    expect(board.squareStyles).toEqual({});
    expect(board.allowDragging).toBe(false);
    expect(moveEvaluationService.evaluateMove).not.toHaveBeenCalled();
  });

  it('keeps a blunder on the board and takes it back when asked', async () => {
    vi.mocked(moveEvaluationService.evaluateMove).mockResolvedValue({
      fen: START, move: 'e4', bestMove: 'd4', bestEvalCp: 30, evalCp: -200, evalLoss: 2.42,
      maxEvalLoss: 0.8, threshold: 0.8, acceptable: false,
    });
    const onUserExplorationMove = vi.fn();
    const view = render(exploring({ onUserExplorationMove, stepBackTrigger: 0 }));
    await drop('e2', 'e4');
    expect(board.position).toContain('4P3');
    expect(onUserExplorationMove).toHaveBeenCalledWith('e4', expect.any(String), expect.objectContaining({
      verdict: 'blunder', message: 'Blunder. e4 loses 2.42 pawns compared with the best move.',
    }));
    view.rerender(exploring({ onUserExplorationMove, stepBackTrigger: 1 }));
    expect(board.position).toBe(START);
  });
});

describe('the queen given away in the game of #1071', () => {
  it('is called a blunder, stays on the board and does not name the better move', async () => {
    const fen = 'r1b1kbnr/pppp1ppp/8/4q3/2BnP3/8/PPPP1PPP/RNBQ1RK1 w kq - 0 6';
    vi.mocked(moveEvaluationService.evaluateMove).mockResolvedValue({
      fen, move: 'Qh5', bestMove: 'c3', bestEvalCp: -20, evalCp: -997, evalLoss: 9.77,
      maxEvalLoss: 0.8, threshold: 0.8, acceptable: false,
    });
    const onUserExplorationMove = vi.fn();
    render(exploring({ initialFen: fen, onUserExplorationMove }));
    await drop('d1', 'h5');
    expect(board.position).toContain('4q2Q');
    expect(onUserExplorationMove).toHaveBeenCalledWith('Qh5', expect.any(String), expect.objectContaining({
      verdict: 'blunder', message: 'Blunder. Qh5 loses 9.77 pawns compared with the best move.',
    }));
  });
});

describe('the reply to an exploration move', () => {
  afterEach(() => vi.useRealTimers());

  const enter = () => {
    const view = renderHook(() => useLineExploration({
      activePuzzle: PUZZLE, currentBoardFen: AFTER_E4, currentEvalCp: 0, isEvalUnknown: false,
      onUpdateEval: vi.fn(), onFeedbackChange: vi.fn(),
    }));
    act(() => view.result.current.handleEnterExploration('CHESSPROBE', undefined, START));
    return view;
  };

  it('is asked for after an accepted move', () => {
    const { result } = enter();
    act(() => result.current.handleUserExplorationMove('e4', AFTER_E4, { verdict: 'inaccuracy', message: 'm' }));
    expect(result.current.requestedContinuationFen).toBe(AFTER_E4);
  });

  it.each(['mistake', 'blunder'] as const)('is never asked for after a %s, whatever mode is chosen', (verdict) => {
    const { result } = enter();
    act(() => result.current.handleUserExplorationMove('e4', AFTER_E4, { verdict, message: 'm' }));
    expect(result.current.requestedContinuationFen).toBeUndefined();
    act(() => result.current.handleExplorationPlayModeChange('BOTH_SIDES'));
    act(() => result.current.handleExplorationPlayModeChange('CHESSPROBE'));
    expect(result.current.requestedContinuationFen).toBeUndefined();
  });
});

describe("the panel's mistake rate", () => {
  const weakness = {
    clusterId: 'c', clusterType: 'DYNAMIC' as const, rank: 1, criticality: 'BLUNDER', puzzleCount: 1, indexInWeakness: 1,
    mistakePositionPercentage: 61.6, checkedPositionCount: 31,
  };
  const panel = (puzzle: Puzzle) => render(<PuzzleFeedbackPanel puzzle={puzzle} feedback={{ status: 'IDLE' }} />);

  it("is the weakness's for a weakness puzzle, with no position figures", () => {
    panel({ ...PUZZLE, weakness });
    expect(screen.getByText('Weakness mistake rate')).toBeInTheDocument();
    expect(screen.getByText('62% of 31 checked positions')).toBeInTheDocument();
    expect(screen.queryByText('Times Reached')).not.toBeInTheDocument();
  });

  it('is absent when the weakness has no percentage', () => {
    panel({ ...PUZZLE, weakness: { ...weakness, mistakePositionPercentage: null } });
    expect(screen.queryByText(/mistake rate/i)).not.toBeInTheDocument();
  });

  it("is the position's own without a weakness", () => {
    panel(PUZZLE);
    expect(screen.getByText('1 game')).toBeInTheDocument();
  });

  it('offers Try again only under a mistake', () => {
    const onTakeBackMove = vi.fn();
    render(
      <PuzzleFeedbackPanel
        puzzle={PUZZLE} feedback={{ status: 'EXPLORING' }} isExplorationActive explorationPlayMode="BOTH_SIDES"
        explorationFeedback={{ type: 'mistake', message: 'Mistake.' }} onTakeBackMove={onTakeBackMove}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onTakeBackMove).toHaveBeenCalled();
  });
});
