import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useLineExploration } from '@/hooks/useLineExploration';
import * as api from '@/services/api';
import { continuationService } from '@/services/continuationService';
import { Puzzle } from '@/types/puzzle';

vi.mock('@/services/api', async () => {
  const actual = await vi.importActual<typeof import('@/services/api')>('@/services/api');
  return {
    ...actual,
    fetchPuzzleContinuation: vi.fn(),
    evaluateMove: vi.fn(),
  };
});

const mockPuzzle: Puzzle = {
  puzzleId: 'puzzle-1',
  fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  playerColor: 'WHITE',
  targetMove: 'e4',
  openingTitle: 'Test Opening',
  acceptableMoves: [],
  movesPlayed: [],
  priority: 1,
  timesReached: 1,
  mistakeCount: 1,
  mistakeRate: 1,
  evalCp: 35,
};

describe('useLineExploration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('starts inactive and enters exploration mode', () => {
    const onUpdateEval = vi.fn();
    const onFeedbackChange = vi.fn();
    const onExitExploration = vi.fn();

    const { result } = renderHook(() =>
      useLineExploration({
        activePuzzle: mockPuzzle,
        currentBoardFen: mockPuzzle.fen,
        currentEvalCp: 35,
        isEvalUnknown: false,
        onUpdateEval,
        onFeedbackChange,
        onExitExploration,
      })
    );

    expect(result.current.isExplorationActive).toBe(false);

    act(() => {
      result.current.handleEnterExploration('CHESSPROBE');
    });

    expect(result.current.isExplorationActive).toBe(true);
    expect(result.current.explorationPlayMode).toBe('CHESSPROBE');
    expect(onFeedbackChange).toHaveBeenCalledWith({ status: 'EXPLORING' });
  });

  it('updates evaluation when a user exploration move is performed', () => {
    const onUpdateEval = vi.fn();
    const onFeedbackChange = vi.fn();
    const onExitExploration = vi.fn();

    let boardFen = mockPuzzle.fen;
    const { result, rerender } = renderHook(() =>
      useLineExploration({
        activePuzzle: mockPuzzle,
        currentBoardFen: boardFen,
        currentEvalCp: 35,
        isEvalUnknown: false,
        onUpdateEval,
        onFeedbackChange,
        onExitExploration,
      })
    );

    act(() => {
      result.current.handleEnterExploration('BOTH_SIDES');
    });

    const nextFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
    act(() => {
      result.current.handleUserExplorationMove('e4', nextFen, {
        verdict: 'best',
        message: 'Best move. No evaluation loss.',
        evalCp: 40,
        fromFen: mockPuzzle.fen,
      });
      boardFen = nextFen;
    });
    rerender();

    expect(onUpdateEval).toHaveBeenCalledWith(40, false);
    expect(result.current.explorationFeedback?.type).toBe('best');
  });

  it('exits exploration cleanly and notifies onExitExploration', () => {
    const onUpdateEval = vi.fn();
    const onFeedbackChange = vi.fn();
    const onExitExploration = vi.fn();

    const { result } = renderHook(() =>
      useLineExploration({
        activePuzzle: mockPuzzle,
        currentBoardFen: mockPuzzle.fen,
        currentEvalCp: 35,
        isEvalUnknown: false,
        onUpdateEval,
        onFeedbackChange,
        onExitExploration,
      })
    );

    act(() => {
      result.current.handleEnterExploration('CHESSPROBE');
    });
    expect(result.current.isExplorationActive).toBe(true);

    act(() => {
      result.current.handleExitExploration();
    });

    expect(result.current.isExplorationActive).toBe(false);
    expect(result.current.explorationPlayMode).toBeUndefined();
    expect(onExitExploration).toHaveBeenCalled();
  });

  it('keeps the verdict and message of an accepted move', () => {
    const onUpdateEval = vi.fn();
    const onFeedbackChange = vi.fn();

    let boardFen = mockPuzzle.fen;
    const { result, rerender } = renderHook(() =>
      useLineExploration({
        activePuzzle: mockPuzzle,
        currentBoardFen: boardFen,
        currentEvalCp: 35,
        isEvalUnknown: false,
        onUpdateEval,
        onFeedbackChange,
      })
    );

    act(() => {
      result.current.handleEnterExploration('BOTH_SIDES');
    });

    const nextFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
    act(() => {
      result.current.handleUserExplorationMove('e4', nextFen, {
        verdict: 'good',
        message: 'Good move. It loses 0.25 pawns compared with the best move.',
        evalCp: 30,
        fromFen: mockPuzzle.fen,
      });
      boardFen = nextFen;
    });
    rerender();

    expect(result.current.explorationFeedback?.type).toBe('good');
    expect(result.current.explorationFeedback?.message).toBe(
      'Good move. It loses 0.25 pawns compared with the best move.'
    );
  });

  describe('entry without an explicit play mode (issue 842)', () => {
    const opponentTurnFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';

    const renderAt = (boardFen: string) =>
      renderHook(() =>
        useLineExploration({
          activePuzzle: mockPuzzle,
          currentBoardFen: boardFen,
          currentEvalCp: 35,
          isEvalUnknown: false,
          onUpdateEval: vi.fn(),
          onFeedbackChange: vi.fn(),
        })
      );

    beforeEach(() => {
      continuationService.clear();
      vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue({
        fen: opponentTurnFen,
        requestedMode: 'ENGINE',
        effectiveProvider: 'ENGINE',
        candidates: [],
      });
    });

    it('defaults to vs ChessProbe mode', () => {
      const { result } = renderAt(opponentTurnFen);

      act(() => {
        result.current.handleEnterExploration(undefined, 'e4');
      });

      expect(result.current.explorationPlayMode).toBe('CHESSPROBE');
    });

    it('holds ChessProbe\'s reply for a moment, so the move being explored is seen first', async () => {
      vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue({
        fen: opponentTurnFen,
        requestedMode: 'ENGINE',
        effectiveProvider: 'ENGINE',
        candidates: [{ move: 'e5', resultingFen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', providerType: 'ENGINE' }],
      });
      vi.useFakeTimers();
      const { result } = renderAt(opponentTurnFen);
      await act(async () => {
        result.current.handleEnterExploration(undefined, 'e4');
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(result.current.pendingContinuationCandidate).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(result.current.pendingContinuationCandidate?.move).toBe('e5');
      vi.useRealTimers();
    });

    it('requests the engine continuation immediately when the opponent is to move', async () => {
      const { result } = renderAt(opponentTurnFen);

      act(() => {
        result.current.handleEnterExploration(undefined, 'e4');
      });

      await waitFor(() => {
        expect(api.fetchPuzzleContinuation).toHaveBeenCalledWith(opponentTurnFen, 'ENGINE');
      });
    });

    it('does not ask the engine to move for the user on the user’s own turn', async () => {
      const { result } = renderAt(mockPuzzle.fen);

      act(() => {
        result.current.handleEnterExploration();
      });

      expect(result.current.explorationPlayMode).toBe('CHESSPROBE');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(api.fetchPuzzleContinuation).not.toHaveBeenCalled();
    });

    it('asks for no reply once the move being explored has ended the game', async () => {
      const mated = 'R5k1/5ppp/8/8/8/8/5PPP/6K1 b - - 1 1';
      const { result } = renderAt(mated);

      act(() => {
        result.current.handleEnterExploration(undefined, 'Ra8#');
      });
      act(() => {
        result.current.handleUserExplorationMove('Ra8#', mated, { verdict: 'best', message: 'Best move. No evaluation loss.', evalCp: 9990 });
      });

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(result.current.requestedContinuationFen).toBeUndefined();
      expect(api.fetchPuzzleContinuation).not.toHaveBeenCalled();
    });

    it('does not ask the engine to play the user’s side after the user moves an opponent piece', async () => {
      let boardFen = opponentTurnFen;
      const { result, rerender } = renderHook(() =>
        useLineExploration({
          activePuzzle: mockPuzzle,
          currentBoardFen: boardFen,
          currentEvalCp: 35,
          isEvalUnknown: false,
          onUpdateEval: vi.fn(),
          onFeedbackChange: vi.fn(),
        })
      );

      act(() => {
        result.current.handleEnterExploration(undefined, 'e4');
      });

      // Before the engine reply lands, the user plays Black's move themselves: White (the user) is to move.
      const userTurnFen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2';
      act(() => {
        result.current.handleUserExplorationMove('e5', userTurnFen, { verdict: 'best', message: 'Best move. No evaluation loss.', evalCp: 30 });
        boardFen = userTurnFen;
      });
      rerender();

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(api.fetchPuzzleContinuation).not.toHaveBeenCalledWith(userTurnFen, expect.anything());
    });

    it('keeps an explicit Play Both Sides entry free of engine continuation requests', async () => {
      const { result } = renderAt(opponentTurnFen);

      act(() => {
        result.current.handleEnterExploration('BOTH_SIDES');
      });

      expect(result.current.explorationPlayMode).toBe('BOTH_SIDES');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(api.fetchPuzzleContinuation).not.toHaveBeenCalled();
    });
  });

  it('clears exploration feedback when resetExploration is invoked', () => {
    const onUpdateEval = vi.fn();
    const onFeedbackChange = vi.fn();

    let boardFen = mockPuzzle.fen;
    const { result, rerender } = renderHook(() =>
      useLineExploration({
        activePuzzle: mockPuzzle,
        currentBoardFen: boardFen,
        currentEvalCp: 35,
        isEvalUnknown: false,
        onUpdateEval,
        onFeedbackChange,
      })
    );

    act(() => {
      result.current.handleEnterExploration('BOTH_SIDES');
    });

    const nextFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
    act(() => {
      result.current.handleUserExplorationMove('e4', nextFen, {
        verdict: 'best',
        message: 'Best move. No evaluation loss.',
        evalCp: 40,
        fromFen: mockPuzzle.fen,
      });
      boardFen = nextFen;
    });
    rerender();
    expect(result.current.explorationFeedback?.type).toBe('best');

    act(() => {
      result.current.resetExploration();
      boardFen = mockPuzzle.fen;
    });
    rerender();
    expect(result.current.explorationFeedback).toBeNull();
  });
});
