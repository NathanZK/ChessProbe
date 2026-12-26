package com.chessprobe.service.clustering

import com.github.bhlangonijr.chesslib.Board
import com.github.bhlangonijr.chesslib.Piece
import com.github.bhlangonijr.chesslib.PieceType
import com.github.bhlangonijr.chesslib.move.Move

private val SAN_PATTERN = Regex("^([KQRBN])?([a-h])?([1-8])?x?([a-h][1-8])(?:=?\\(?([QRBNqrbn])\\)?)?$")

/**
 * Resolves a move given in either UCI (`g1f3`, `e7e8q`) or SAN to a legal move in the current position. SAN is matched
 * structurally rather than by string, so common variants are accepted: `0-0` castling, `e8Q`/`e8=q`/`e8(Q)`
 * promotions, `e.p.` suffixes, check and evaluation annotations, and over-disambiguated moves (`Ngf3`). Illegal or
 * ambiguous notation throws [IllegalArgumentException].
 */
internal fun resolveLegalMove(
    board: Board,
    notation: String,
): Move {
    val legalMoves = board.legalMoves()
    legalMoves.find { it.toString() == notation.trim().lowercase() }?.let { return it }
    val candidates = parseSan(notation)?.let { san -> legalMoves.filter { san.matches(board, it) } }.orEmpty()
    return candidates.singleOrNull()
        ?: throw IllegalArgumentException("Illegal nominal PV move '$notation' for FEN ${board.fen}")
}

private fun parseSan(notation: String): SanMove? {
    val cleaned =
        notation
            .trim()
            .removeSuffix("e.p.")
            .trim()
            .trimEnd('+', '#', '!', '?')
    return when (cleaned.replace('0', 'O')) {
        "O-O" -> SanMove.castle(kingside = true)
        "O-O-O" -> SanMove.castle(kingside = false)
        else -> SAN_PATTERN.matchEntire(cleaned)?.let(SanMove::fromMatch)
    }
}

/** A parsed SAN move: the constraints a legal move must satisfy to match it. */
private data class SanMove(
    val pieceType: PieceType,
    val fromFile: Char? = null,
    val fromRank: Char? = null,
    val toSquare: String? = null,
    val toFiles: Set<Char> = emptySet(),
    val promotion: PieceType? = null,
) {
    fun matches(
        board: Board,
        move: Move,
    ): Boolean {
        val from = move.from.name.lowercase()
        val to = move.to.name.lowercase()
        val movePromotion = if (move.promotion == Piece.NONE) null else move.promotion.pieceType
        return board.getPiece(move.from).pieceType == pieceType &&
            (fromFile == null || from[0] == fromFile) &&
            (fromRank == null || from[1] == fromRank) &&
            (toSquare == null || to == toSquare) &&
            (toFiles.isEmpty() || (from[0] == 'e' && to[0] in toFiles)) &&
            movePromotion == promotion
    }

    companion object {
        private val PIECES =
            mapOf('K' to PieceType.KING, 'Q' to PieceType.QUEEN, 'R' to PieceType.ROOK, 'B' to PieceType.BISHOP, 'N' to PieceType.KNIGHT)

        fun castle(kingside: Boolean) = SanMove(pieceType = PieceType.KING, toFiles = setOf(if (kingside) 'g' else 'c'))

        fun fromMatch(match: MatchResult): SanMove {
            val (piece, file, rank, square, promotion) = match.destructured
            return SanMove(
                pieceType = piece.firstOrNull()?.let { PIECES.getValue(it) } ?: PieceType.PAWN,
                fromFile = file.firstOrNull(),
                fromRank = rank.firstOrNull(),
                toSquare = square,
                promotion = promotion.firstOrNull()?.let { PIECES.getValue(it.uppercaseChar()) },
            )
        }
    }
}
