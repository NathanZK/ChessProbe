import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoardControls } from '@/components/BoardControls';
import { EvalBar } from '@/components/EvalBar';
import { LineExplorationWorkbench } from '@/components/LineExplorationWorkbench';
import { evalAfterMove } from '@/utils/chessMove';
import { endedEval } from '@/utils/gameEnding';
import { formatEvaluation } from '@/utils/gameAnalysisFilters';

const WHITE_TO_MOVE = 'k7/8/1K6/8/8/8/8/7R w - - 0 1';
const BLACK_TO_MOVE = 'k7/8/1K6/8/8/8/8/7R b - - 0 1';
const MATED = 'k6R/8/1K6/8/8/8/8/8 b - - 1 1';

describe('a line that ends or is close to it', () => {
  afterEach(cleanup);

  it('counts the move that was played: mate in 3 is mate in 2 after it, for either side', () => {
    expect(formatEvaluation(evalAfterMove(9970, WHITE_TO_MOVE))).toBe('M2');
    expect(formatEvaluation(evalAfterMove(9970, BLACK_TO_MOVE))).toBe('-M2');
    // The side being mated has used up none of the mating side's moves.
    expect(formatEvaluation(evalAfterMove(-9980, BLACK_TO_MOVE))).toBe('M2');
    expect(evalAfterMove(120, BLACK_TO_MOVE)).toBe(-120);
  });

  it('shows the result once the board is mate or drawn', () => {
    expect(endedEval(MATED)).toBe(10000);
    expect(endedEval('k7/2Q5/1K6/8/8/8/8/8 b - - 0 1')).toBe(0);
    expect(endedEval(WHITE_TO_MOVE)).toBeNull();
    render(<EvalBar evalCp={10000} />);
    expect(screen.getByText('1-0')).toBeInTheDocument();
  });

  it('asks for no continuation of a calculated line that ended in mate', () => {
    render(
      <LineExplorationWorkbench
        playerColor="WHITE" activeColorToMove="White" explorationPlayMode="CHALLENGE" activeChallengeCandidate="Rh8#"
        challengeSubmission={{ foundCount: 1, targetCount: 1, isComplete: true, moves: [{ san: 'Rh8#', status: 'strong' }] }}
        challengeBranches={{ 'Rh8#': [{ san: 'Rh8#', fenAfter: MATED, isWhite: true }] }}
      />
    );
    expect(screen.getByText('Checkmate. The line is over.')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('SAN input (e.g. a6)')).not.toBeInTheDocument();
  });
});

describe('Next Puzzle', () => {
  afterEach(cleanup);

  it('moves one puzzle on for a double-click, and leaves no focus for Enter to press again', () => {
    const next = vi.fn();
    render(<BoardControls onUndo={vi.fn()} onRedo={vi.fn()} onHint={vi.fn()} onNextPuzzle={next} canUndo canRedo canReset canHint soundEnabled onToggleSound={vi.fn()} />);
    const button = screen.getByRole('button', { name: /next puzzle/i });
    button.focus();
    fireEvent.click(button, { detail: 1 });
    // Each press of the mouse focuses the button again.
    button.focus();
    fireEvent.click(button, { detail: 2 });
    expect(next).toHaveBeenCalledTimes(1);
    expect(button).not.toHaveFocus();
    // The keyboard's own click has no detail.
    fireEvent.click(button, { detail: 0 });
    expect(next).toHaveBeenCalledTimes(2);
  });
});
