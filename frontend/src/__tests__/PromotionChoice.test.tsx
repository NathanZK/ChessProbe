import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChessBoardArea } from '../components/ChessBoardArea';

let board: {
  position: string;
  onPieceDrop: (move: { sourceSquare: string; targetSquare: string }) => boolean;
  onSquareClick: (click: { square: string; piece?: unknown }) => void;
};
vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: typeof board }) => {
    board = options;
    return <div />;
  },
}));
vi.mock('../services/soundService', () => ({ playSound: vi.fn(), soundService: { playSound: vi.fn(), isSoundEnabled: () => false } }));

// A queen on c8 is stalemate; only the rook wins.
const ONLY_A_ROOK = '8/k1P5/8/1K6/8/8/8/8 w - - 0 1';
const show = () => {
  const onMoveAttempt = vi.fn();
  render(<ChessBoardArea initialFen={ONLY_A_ROOK} playerColor="WHITE" targetMove="c8=R" acceptableMoves={[]} movesPlayed={[]} onMoveAttempt={onMoveAttempt} />);
  return onMoveAttempt;
};
const drop = () => act(async () => { board.onPieceDrop({ sourceSquare: 'c7', targetSquare: 'c8' }); });

describe('promoting a pawn', () => {
  afterEach(cleanup);

  it('asks for the piece, so a puzzle whose answer is a rook can be solved', async () => {
    const onMoveAttempt = show();
    await drop();
    expect(onMoveAttempt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Rook' }));
    expect(onMoveAttempt).toHaveBeenCalledWith('c8=R', true, false, undefined, true);
    expect(board.position).toMatch(/^2R5\//);
    expect(screen.queryByRole('group', { name: 'Promote to' })).not.toBeInTheDocument();
  });

  it('asks the same after two clicks, and Cancel plays nothing', () => {
    const onMoveAttempt = show();
    act(() => board.onSquareClick({ square: 'c7', piece: {} }));
    act(() => board.onSquareClick({ square: 'c8' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Promote to' })).not.toBeInTheDocument();
    expect(onMoveAttempt).not.toHaveBeenCalled();
    expect(board.position).toMatch(/^8\/k1P5\//);
  });
});
