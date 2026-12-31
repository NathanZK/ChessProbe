import type { RecurringWeaknessResponse } from '@/services/api';

type Traits = NonNullable<RecurringWeaknessResponse['traits']>;

const PHASES: Record<string, string> = { OPENING: 'openings', MIDDLEGAME: 'middlegames', ENDGAME: 'endgames' };

/** The entry with the highest count; the first of equals. */
const largest = (counts: Record<string, number>) => Object.entries(counts).sort(([, a], [, b]) => b - a)[0] ?? ['', 0];

function where(phases: Traits['phases']): string {
  const total = Object.values(phases).reduce((sum, count) => sum + count, 0);
  const [phase, count] = largest(phases);
  return count / total >= 0.6 ? `Mostly ${PHASES[phase]} (${count} of ${total}).` : 'Spread over different stages of the game.';
}

/** Which piece should have moved, and what its move did when that is common enough to look for. */
function betterMove(traits: Traits): string {
  const total = traits.betterMoveCount;
  const [piece, count] = largest(traits.betterMovePieces);
  const which = count / total >= 1 / 3
    ? `The better move was most often with the ${piece.toLowerCase()} (${count} of ${total}).`
    : 'The better moves were with different pieces.';
  const did = [
    traits.betterMoveCaptures / total >= 0.25 && `${traits.betterMoveCaptures} captured`,
    traits.betterMoveChecks / total >= 0.25 && `${traits.betterMoveChecks} gave check`,
    traits.missedForcedMates >= 2 && `${traits.missedForcedMates} forced mate`,
  ].filter(Boolean);
  if (did.length === 0) return which;
  const last = did.pop();
  // Counts first: "forced mate in 11" reads as a mate in eleven moves.
  return `${which} Of all ${total}, ${did.length > 0 ? `${did.join(', ')} and ${last}` : last}.`;
}

/** What a weakness's mistakes have in common, in counts only: a mixed group is called mixed. */
export const describeWeakness = (traits: Traits): string =>
  traits.betterMoveCount > 0 ? `${where(traits.phases)} ${betterMove(traits)}` : where(traits.phases);
