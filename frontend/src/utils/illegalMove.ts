import { Chess, type Square } from 'chess.js';

/** Whether the piece could go there if nothing had to be said about its king. */
function reaches(game: Chess, from: Square, to: Square): boolean {
  const us = game.turn();
  if (game.get(from)?.type === 'k') {
    const distance = Math.max(Math.abs(from.charCodeAt(0) - to.charCodeAt(0)), Math.abs(Number(from[1]) - Number(to[1])));
    return distance === 1 && game.get(to)?.color !== us;
  }
  // A knight stands in for the king: it blocks the same lines, and with no king nothing is pinned.
  const probe = new Chess(game.fen(), { skipValidation: true });
  const [king] = probe.findPiece({ type: 'k', color: us });
  probe.remove(king);
  probe.put({ type: 'n', color: us }, king);
  return probe.moves({ square: from, verbose: true }).some((move) => move.to === to);
}

/** Why the side to move cannot move from `from` to `to`; null when it can, or when that was no attempt to move. */
export function illegalMoveReason(game: Chess, from: string, to: string): string | null {
  const source = from as Square;
  if (from === to || game.get(source)?.color !== game.turn()) return null;
  if (game.moves({ square: source, verbose: true }).some((move) => move.to === to)) return null;
  if (game.inCheck()) return "Your king is in check. That move doesn't stop it.";
  return reaches(game, source, to as Square) ? 'That move leaves your king in check.' : "That move isn't legal.";
}
