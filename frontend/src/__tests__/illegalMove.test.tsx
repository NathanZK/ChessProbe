import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Chess } from 'chess.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChessBoardArea } from '../components/ChessBoardArea';
import { illegalMoveReason } from '../utils/illegalMove';

let board: { onPieceDrop: (a: object) => boolean; onSquareClick: (a: object) => void };
vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: typeof board }) => {
    board = options;
    return <div />;
  },
}));
vi.mock('../services/soundService', () => ({ playSound: vi.fn(), soundService: { playSound: vi.fn(), isSoundEnabled: () => false } }));

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const CHECKED = '4k3/8/8/8/8/8/4r3/R3K3 w - - 0 1';
const PINNED = '4r1k1/8/8/8/8/8/4B3/4K3 w - - 0 1';

describe('why a move is not legal', () => {
  it.each([
    ['no piece goes there', START, 'e2', 'e5', "That move isn't legal."],
    ['your own piece is there', START, 'a1', 'a2', "That move isn't legal."],
    ['the king is in check', CHECKED, 'a1', 'a2', "Your king is in check. That move doesn't stop it."],
    ['the piece is pinned', PINNED, 'e2', 'd3', 'That move leaves your king in check.'],
    ['the king would step into check', '3r2k1/8/8/8/8/8/8/4K3 w - - 0 1', 'e1', 'd1', 'That move leaves your king in check.'],
    ['the king is still in the way of its own rook', '7k/8/8/8/8/8/8/R3K3 w - - 0 1', 'a1', 'h1', "That move isn't legal."],
    ['the move is legal', START, 'e2', 'e4', null],
    ['the piece is put back', START, 'e2', 'e2', null],
    ['it is not that side’s turn', START, 'e7', 'e2', null],
  ])('%s', (_why, fen, from, to, reason) => {
    expect(illegalMoveReason(new Chess(fen), from, to)).toBe(reason);
  });
});

describe('the board says so', () => {
  afterEach(cleanup);
  const onMoveAttempt = vi.fn();
  const show = (isLocked = false) => render(
    <ChessBoardArea
      initialFen={START} playerColor="WHITE" targetMove="d4" acceptableMoves={[]} movesPlayed={[]}
      onMoveAttempt={onMoveAttempt} isLocked={isLocked}
    />,
  );
  const drop = (from: string, to: string) => act(() => { board.onPieceDrop({ sourceSquare: from, targetSquare: to }); });
  const click = (square: string) => act(() => board.onSquareClick({ square }));

  it('on a drop or a click, without recording an attempt, until the next move', () => {
    show();
    drop('e2', 'e5');
    expect(screen.getByRole('status')).toHaveTextContent("That move isn't legal.");
    expect(onMoveAttempt).not.toHaveBeenCalled();
    drop('e2', 'e4');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    cleanup();
    show();
    click('g1');
    click('g4');
    expect(screen.getByRole('status')).toHaveTextContent("That move isn't legal.");
  });

  it('not for selecting another piece, nor on a locked board', () => {
    show();
    click('g1');
    click('b1');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    cleanup();
    show(true);
    drop('e2', 'e5');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
