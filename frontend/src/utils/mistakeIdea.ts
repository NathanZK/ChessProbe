import type { MistakeIdea } from '@/services/api';

const name = (piece: string | null) => (piece ?? '').toLowerCase();

/** "your king and rook", or "your king, queen and rook"; two of one kind are "both your rooks". */
function pieceList(whose: 'your' | 'the', pieces: string[]): string {
  const names = pieces.map(name);
  if (names.length === 2 && names[0] === names[1]) return `both ${whose === 'your' ? 'your ' : ''}${names[0]}s`;
  return `${whose} ${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

const mate = (moves: number | null) => (moves === 1 ? 'checkmate' : `a forced mate in ${moves}`);

/** What went wrong, and what to look for next time. `played` is the mistake, in SAN. */
export function describeIdea(idea: MistakeIdea, played: string): { what: string; next: string } {
  const { move, square, mateIn } = idea;
  const piece = name(idea.piece);
  const isCheck = /[+#]$/.test(move);
  const wins = idea.forPawn ? 'wins it for a pawn' : 'wins it';
  switch (idea.kind) {
    case 'ALLOWS_MATE':
      return {
        what: mateIn === 1 ? `${move} is checkmate.` : `${move} starts ${mate(mateIn)}.`,
        next: isCheck
          ? 'Before you move, look at every check your opponent would have.'
          : 'Before you move, ask what your opponent threatens around your king.',
      };
    case 'MISSED_MATE':
      return {
        what: mateIn === 1 ? `${move} was checkmate.` : `${move} started ${mate(mateIn)}.`,
        next: isCheck
          ? 'Look at every check you have before anything else.'
          : 'When their king is short of squares, look for quiet moves that threaten mate too.',
      };
    case 'MOVED_INTO_CAPTURE':
      return {
        what: `Your ${piece} on ${square} can be taken: ${move} ${wins}.`,
        next: 'Before you let go of a piece, ask what can take it on its new square.',
      };
    case 'LEFT_ATTACKED':
      return {
        what: `Your ${piece} on ${square} was already attacked, and ${played} leaves it there: ${move} ${wins}.`,
        next: 'Before your own plan, ask what your opponent is already attacking.',
      };
    case 'ALLOWS_FORK':
      return {
        what: `${move} attacks ${pieceList('your', idea.targets)} at once and wins the ${piece}${idea.forPawn ? ' for a pawn' : ''}.`,
        next: 'Before you move, ask which square would let one piece attack two of yours.',
      };
    case 'MISSED_CAPTURE':
      return {
        what: `The ${piece} on ${square} could be taken: ${move} ${wins}.`,
        next: 'Before your own plan, look at everything you can take.',
      };
    case 'MISSED_FORK':
      return {
        what: `${move} attacked ${pieceList('the', idea.targets)} at once and won the ${piece}${idea.forPawn ? ' for a pawn' : ''}.`,
        next: 'Look for a square from which one piece attacks two.',
      };
  }
}
