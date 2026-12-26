import { describe, expect, it } from 'vitest';
import { describeWeakness } from '../utils/weaknessTraits';

const traits = {
  phases: { ENDGAME: 9, MIDDLEGAME: 3 },
  betterMoveCount: 12,
  betterMovePieces: { ROOK: 3, QUEEN: 8, PAWN: 1 },
  betterMoveCaptures: 2,
  betterMoveChecks: 3,
  missedForcedMates: 2,
};

describe('describeWeakness', () => {
  it('names the usual phase and piece, and what the better move did when that is common', () => {
    expect(describeWeakness(traits)).toBe(
      'Mostly endgames (9 of 12). The better move was most often with the queen (8 of 12). Of all 12, 3 gave check and 2 forced mate.'
    );
  });

  it('calls a mixed group mixed', () => {
    expect(describeWeakness({
      ...traits,
      phases: { OPENING: 4, MIDDLEGAME: 5, ENDGAME: 3 },
      betterMovePieces: { PAWN: 3, KNIGHT: 3, ROOK: 3, QUEEN: 3 },
      betterMoveChecks: 0,
      missedForcedMates: 1,
    })).toBe('Spread over different stages of the game. The better moves were with different pieces.');
  });

  it('says nothing about better moves when none is stored', () => {
    expect(describeWeakness({ ...traits, betterMoveCount: 0, betterMovePieces: {} })).toBe('Mostly endgames (9 of 12).');
  });
});
