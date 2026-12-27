import { Chess } from 'chess.js';

/** White's score once the game has ended in `fen`: 10000 for the side that mated, 0 for a draw; null while it goes on. */
export function endedEval(fen: string): number | null {
  const ending = gameEndingAt(fen);
  if (!ending) return null;
  if (ending !== 'Checkmate') return 0;
  return fen.split(' ')[1] === 'b' ? 10000 : -10000;
}

/** How the game has ended in `fen`, or null while there is still something to play. */
export function gameEndingAt(fen: string | null | undefined): string | null {
  if (!fen) return null;
  try {
    const game = new Chess(fen);
    if (!game.isGameOver()) return null;
    if (game.isCheckmate()) return 'Checkmate';
    return game.isStalemate() ? 'Stalemate' : 'Draw';
  } catch {
    return null;
  }
}
