import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MistakeReply } from '@/components/MistakeReply';
import type { MistakeIdea } from '@/services/api';
import { describeIdea } from '@/utils/mistakeIdea';

const idea = (over: Partial<MistakeIdea>): MistakeIdea => ({
  kind: 'ALLOWS_MATE', move: 'Rd1#', piece: null, square: null, forPawn: false, targets: [], mateIn: null, revealsBestMove: false, ...over,
});

describe('what a miss allowed', () => {
  afterEach(cleanup);

  it('names the reply and plays it on the board, one move at a time', () => {
    const onShow = vi.fn();
    const explanation = { reply: ['Rd2', 'Kf1', 'Rc2'], idea: null };
    const { rerender } = render(<MistakeReply move="Ra6" explanation={explanation} shown={null} onShow={onShow} />);
    expect(screen.getByText('A strong answer to Ra6 is Rd2.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show Rd2 on the board' }));
    expect(onShow).toHaveBeenLastCalledWith(1);

    rerender(<MistakeReply move="Ra6" explanation={explanation} shown={3} onShow={onShow} />);
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(onShow).toHaveBeenLastCalledWith(2);
    fireEvent.click(screen.getByRole('button', { name: 'Back to the puzzle' }));
    expect(onShow).toHaveBeenLastCalledWith(null);
  });

  it('says that it is looking, that it is not sure, and nothing when it could not ask', () => {
    const { rerender, container } = render(<MistakeReply move="Ra6" explanation={undefined} shown={null} onShow={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Looking for a strong answer to Ra6…');
    rerender(<MistakeReply move="Ra6" explanation={{ reply: [], idea: null }} shown={null} onShow={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('ChessProbe found no single answer that punishes Ra6.');
    rerender(<MistakeReply move="Ra6" explanation={null} shown={null} onShow={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('says the idea and what to look for, but keeps an idea that gives the answer away', () => {
    const { rerender } = render(<MistakeReply move="Ra7" explanation={{ reply: ['Rd1#'], idea: idea({ mateIn: 1 }) }} shown={null} onShow={vi.fn()} />);
    expect(screen.getByText('Rd1# is checkmate.')).toBeInTheDocument();
    expect(screen.getByText('Next time: Before you move, look at every check your opponent would have.')).toBeInTheDocument();
    rerender(<MistakeReply move="h3" explanation={{ reply: ['Qxd1+'], idea: idea({ kind: 'MISSED_MATE', move: 'Rd8#', mateIn: 1, revealsBestMove: true }) }} shown={null} onShow={vi.fn()} />);
    expect(screen.getByTestId('mistake-reply')).not.toHaveTextContent('Rd8#');
    // Known but kept back is not the same as unknown (F222).
    expect(screen.getByRole('status')).toHaveTextContent('ChessProbe knows what h3 missed, and tells you once you solve this');
  });

  it.each([
    [{ kind: 'ALLOWS_MATE', move: 'Rd2', mateIn: 3 }, 'Rd2 starts a forced mate in 3.'],
    [{ kind: 'MOVED_INTO_CAPTURE', move: 'dxe5', piece: 'KNIGHT', square: 'e5' }, 'Your knight on e5 can be taken: dxe5 wins it.'],
    [{ kind: 'LEFT_ATTACKED', move: 'cxd4', piece: 'BISHOP', square: 'd4', forPawn: true }, 'Your bishop on d4 was already attacked, and h3 leaves it there: cxd4 wins it for a pawn.'],
    [{ kind: 'ALLOWS_FORK', move: 'Nc2+', piece: 'ROOK', targets: ['KING', 'ROOK'] }, 'Nc2+ attacks your king and rook at once and wins the rook.'],
    [{ kind: 'ALLOWS_FORK', move: 'Ne2', piece: 'ROOK', targets: ['ROOK', 'ROOK'] }, 'Ne2 attacks both your rooks at once and wins the rook.'],
  ] as [Partial<MistakeIdea>, string][])('writes %o', (over, text) => {
    expect(describeIdea(idea(over), 'h3').what).toBe(text);
  });
});
