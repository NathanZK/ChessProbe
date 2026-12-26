import { Chess } from 'chess.js';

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
