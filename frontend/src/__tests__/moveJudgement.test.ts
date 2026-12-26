import { describe, expect, it } from 'vitest';
import { judgeMove, moveVerdictMessage, refusedMoveMessage } from '../utils/moveJudgement';

const facts = (evalLoss: number | null, evalCp: number | null = 10, isBest = false) => ({ evalLoss, evalCp, isBest });

describe('judgeMove', () => {
  it.each([
    [0, 'good'], [0.29, 'good'], [0.3, 'inaccuracy'], [0.79, 'inaccuracy'], [0.8, 'mistake'],
    [1.49, 'mistake'], [1.5, 'blunder'], [2.42, 'blunder'], [null, 'unscored'],
  ])('a loss of %s is %s', (loss, verdict) => {
    expect(judgeMove(facts(loss))).toBe(verdict);
  });

  it('calls the engine move best, and nothing it cannot compare good or best', () => {
    expect(judgeMove(facts(0, 10, true))).toBe('best');
    expect(judgeMove(facts(0, null, true))).toBe('unscored');
  });
});

describe('moveVerdictMessage', () => {
  it.each([
    [facts(0, 10, true), 'Best move. No evaluation loss.'],
    [facts(0.12), 'Good move. It loses 0.12 pawns compared with the best move (d4).'],
    [facts(0.55), 'Inaccuracy. It loses 0.55 pawns compared with the best move (d4).'],
    [facts(2.42), 'Blunder. Nf6 loses 2.42 pawns compared with the best move.'],
    [facts(null), 'This move could not be evaluated.'],
    [facts(0, null), "The engine can't compare moves here."],
  ])('words %o', (given, message) => {
    expect(moveVerdictMessage('Nf6', given, 'd4')).toBe(message);
  });

  it.each([
    [8, 'Blunder. Nf6 misses a forced mate.'],
    [0.55, 'Inaccuracy. It misses a forced mate.'],
  ])('names a missed forced mate, not a loss of %s pawns', (loss, message) => {
    expect(moveVerdictMessage('Nf6', { ...facts(loss, 400), bestEvalCp: 9970 }, 'd4')).toBe(message);
  });

  it('keeps the pawn count when the move played also mates', () => {
    expect(moveVerdictMessage('Nf6', { ...facts(0.12, 9950), bestEvalCp: 9970 }, 'd4')).toContain('loses 0.12 pawns');
  });

  it('words a refused blindfold move', () => {
    expect(refusedMoveMessage(2.42)).toBe('Blunder. That loses 2.42 pawns. Try another move.');
    expect(refusedMoveMessage(0.8)).toBe('Mistake. That loses 0.80 pawns. Try another move.');
  });
});
