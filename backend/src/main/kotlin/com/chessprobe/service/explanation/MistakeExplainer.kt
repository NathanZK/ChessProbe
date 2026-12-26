package com.chessprobe.service.explanation

import com.chessprobe.service.EvalScore
import com.chessprobe.service.EvaluationLossPolicy
import com.github.bhlangonijr.chesslib.Board
import com.github.bhlangonijr.chesslib.Piece
import com.github.bhlangonijr.chesslib.PieceType
import com.github.bhlangonijr.chesslib.Square
import com.github.bhlangonijr.chesslib.move.Move

/** An engine line: UCI [moves] from one position, and its [score] as the player who is being taught sees it. */
data class ScoredLine(
    val moves: List<String>,
    val score: EvalScore,
)

/** What one search depth says about a move: the [best] line instead of it, and the opponent's [reply] line after it. */
data class MistakeLines(
    val best: ScoredLine,
    val reply: ScoredLine,
)

/** The idea behind a mistake. Each is claimed only for a position where the board and both engine lines show it. */
enum class ChessIdeaKind {
    /** The reply starts a forced mate. */
    ALLOWS_MATE,

    /** The best move forced mate. */
    MISSED_MATE,

    /** The reply takes the piece just moved. */
    MOVED_INTO_CAPTURE,

    /** The reply takes a piece that was already there to be taken. */
    LEFT_ATTACKED,

    /** The reply attacks two targets with one piece and takes one of them. */
    ALLOWS_FORK,

    /** The best move took a piece for free or for a pawn. */
    MISSED_CAPTURE,

    /** The best move attacked two targets with one piece. */
    MISSED_FORK,
    ;

    /** Naming it gives the better move away, so it has to wait until the puzzle is over. */
    val revealsBestMove: Boolean get() = this == MISSED_MATE || this == MISSED_CAPTURE || this == MISSED_FORK
}

/**
 * @property kind which idea it is.
 * @property move the move that shows the idea, in UCI: the opponent's reply, or for a missed chance the best move.
 * @property givesCheck whether [move] is a check.
 * @property piece the piece lost, or for a missed capture the piece that could be won; null for a mate.
 * @property square where [piece] stands, null for a mate or a fork.
 * @property forPawn whether the side that loses [piece] gets a pawn for it. It never gets more: then no one idea explains the move.
 * @property targets the pieces a fork attacks, the most valuable first.
 * @property mateIn moves to mate, null unless the idea is a mate.
 */
data class ChessIdea(
    val kind: ChessIdeaKind,
    val move: String,
    val givesCheck: Boolean,
    val piece: PieceType? = null,
    val square: Square? = null,
    val forPawn: Boolean = false,
    val targets: List<PieceType> = emptyList(),
    val mateIn: Int? = null,
)

/**
 * Says what a mistake allowed or missed, from the position and engine lines alone. Pure: no engine, no database.
 *
 * It answers null whenever the evidence does not carry a claim, which is the usual case.
 */
object MistakeExplainer {
    /** Below this the move is not clearly a mistake, in pawns. */
    private const val MIN_LOSS = 0.80

    /** Beyond this, in centipawns, the game was lost before the move or is still won after it. */
    private const val DECIDED_CP = 300

    /** Less than a minor piece for a pawn is too little to build a claim on, in pawns. */
    private const val MIN_MATERIAL = 2

    /**
     * A piece lost while the game stays level, in centipawns, was paid for in some other way, so losing it is not what
     * was wrong. Reviewed on 41 such claims: the two bad ones were level, the 39 good ones at least 64 worse.
     */
    private const val MIN_WORSE_CP = 50

    private const val MAX_ALLOWED_MATE = 5
    private const val MAX_MISSED_MATE = 3
    private const val MAX_MISSED_MATE_BY_CHECKS = 5
    private const val QUIET_PLIES = 2

    /** The line that starts with the opponent's strongest reply, in UCI, or null when it would teach nothing sure. */
    fun strongestReply(
        shallow: MistakeLines,
        deep: MistakeLines,
    ): List<String>? {
        if (!isLiveMistake(shallow) || !isLiveMistake(deep)) return null
        val reply = deep.reply.moves.firstOrNull() ?: return null
        if (reply != shallow.reply.moves.firstOrNull()) return null
        // It answers the best move too, so it is not what this move allowed.
        if (reply == deep.best.moves.getOrNull(1)) return null
        return deep.reply.moves
    }

    /** The idea behind playing [played] (UCI) in [fen], when both depths show the same one. */
    fun idea(
        fen: String,
        played: String,
        shallow: MistakeLines,
        deep: MistakeLines,
    ): ChessIdea? {
        val first = ideaAt(fen, played, shallow) ?: return null
        val second = ideaAt(fen, played, deep) ?: return null
        return second.takeIf { it.kind == first.kind && it.move == first.move && it.piece == first.piece && it.square == first.square }
    }

    private fun isLiveMistake(lines: MistakeLines): Boolean {
        val loss = EvaluationLossPolicy.calculateEvalLoss(lines.best.score, lines.reply.score) ?: return false
        return loss >= MIN_LOSS && !isLost(lines.best.score) && !isWon(lines.reply.score)
    }

    private fun isLost(score: EvalScore) = score.mate?.let { it < 0 } ?: ((score.cp ?: 0) <= -DECIDED_CP)

    private fun isWon(score: EvalScore) = score.mate?.let { it > 0 } ?: ((score.cp ?: 0) >= DECIDED_CP)

    private fun ideaAt(
        fen: String,
        played: String,
        lines: MistakeLines,
    ): ChessIdea? {
        if (!isLiveMistake(lines) || lines.best.moves.firstOrNull() == played) return null
        val before = Board().apply { loadFromFen(fen) }
        val after = Board().apply { loadFromFen(fen) }
        after.doMove(Move(played, after.sideToMove))
        val best = replay(before, lines.best.moves)
        val reply = replay(after, lines.reply.moves)
        if (best.isEmpty() || reply.isEmpty()) return null

        allowsMate(lines, reply)?.let { return it }
        missedMate(lines, best)?.let { return it }
        // From here on every claim is about material, which a mate in either line makes pointless to count.
        if (lines.best.score.mate != null || lines.reply.score.mate != null) return null
        return materialIdea(before, after, played, lines)
    }

    private fun materialIdea(
        before: Board,
        after: Board,
        played: String,
        lines: MistakeLines,
    ): ChessIdea? {
        val best = replay(before, lines.best.moves)
        val reply = replay(after, lines.reply.moves)
        val bestResult = settled(best, playerMovesFirst = true) ?: return null
        val replyResult = settled(reply, playerMovesFirst = false) ?: return null
        val taken = replay(before, listOf(played)).single().captured
        val replyBalance = replyResult.balance + value(taken)
        if (bestResult.balance - replyBalance < MIN_MATERIAL) return null

        if (replyBalance <= -MIN_MATERIAL) {
            if ((lines.reply.score.cp ?: 0) > -MIN_WORSE_CP) return null
            val gains = listOfNotNull(taken) + replyResult.won
            if (!isPawnAtMost(gains)) return null
            return losesPiece(before, after, played, best, reply, gains) ?: allowsFork(after, reply, replyResult, gains)
        }
        if (bestResult.balance >= MIN_MATERIAL &&
            isPawnAtMost(bestResult.lost)
        ) {
            return missedCapture(before, played, best, bestResult) ?: missedFork(before, best, bestResult)
        }
        return null
    }

    private fun isPawnAtMost(pieces: List<PieceType>) = pieces.isEmpty() || pieces == listOf(PieceType.PAWN)

    private fun allowsMate(
        lines: MistakeLines,
        reply: List<Ply>,
    ): ChessIdea? {
        val mateIn =
            lines.reply.score.mate
                ?.let { -it } ?: return null
        if (mateIn !in 1..MAX_ALLOWED_MATE) return null
        return ChessIdea(ChessIdeaKind.ALLOWS_MATE, reply.first().uci, reply.first().check, mateIn = mateIn)
    }

    private fun missedMate(
        lines: MistakeLines,
        best: List<Ply>,
    ): ChessIdea? {
        val mateIn = lines.best.score.mate ?: return null
        if (lines.reply.score.mate != null || mateIn < 1) return null
        val onlyChecks = best.size >= 2 * mateIn - 1 && best.filterIndexed { ply, _ -> ply % 2 == 0 }.all { it.check }
        if (mateIn > (if (onlyChecks) MAX_MISSED_MATE_BY_CHECKS else MAX_MISSED_MATE)) return null
        return ChessIdea(ChessIdeaKind.MISSED_MATE, best.first().uci, best.first().check, mateIn = mateIn)
    }

    /** The reply simply takes a piece: the one just moved, or one that was already there to be taken. */
    private fun losesPiece(
        before: Board,
        after: Board,
        played: String,
        best: List<Ply>,
        reply: List<Ply>,
        gains: List<PieceType>,
    ): ChessIdea? {
        val capture = reply.first()
        val piece = capture.captured?.takeIf { it != PieceType.PAWN } ?: return null
        val move = Move(capture.uci, after.sideToMove)
        // The capture has to win material on that square by itself, whatever the rest of the line does.
        val takenByPlayed = before.getPiece(Move(played, before.sideToMove).to).pieceType
        val movedInto = move.to == Move(played, before.sideToMove).to
        val profit = exchange(after, move) - if (movedInto) value(takenByPlayed) else 0
        if (profit < MIN_MATERIAL) return null
        val kind =
            when {
                movedInto -> ChessIdeaKind.MOVED_INTO_CAPTURE
                wasAlreadyLoose(before, move, piece) && !losesSamePiece(best, move.to, piece) -> ChessIdeaKind.LEFT_ATTACKED
                else -> return null
            }
        return ChessIdea(kind, capture.uci, capture.check, piece, move.to, gains.isNotEmpty())
    }

    /** Whether [capture] would already have won [piece] had the opponent been to move in [before]. */
    private fun wasAlreadyLoose(
        before: Board,
        capture: Move,
        piece: PieceType,
    ): Boolean {
        val turned = Board().apply { loadFromFen(before.fen) }
        if (turned.isKingAttacked) return false
        turned.sideToMove = before.sideToMove.flip()
        turned.enPassantTarget = Square.NONE
        return turned.getPiece(capture.to).pieceType == piece &&
            turned.legalMoves().any { it.to == capture.to && exchange(turned, it) >= MIN_MATERIAL }
    }

    private fun losesSamePiece(
        best: List<Ply>,
        square: Square,
        piece: PieceType,
    ): Boolean = best.filterIndexed { ply, _ -> ply % 2 == 1 }.any { it.captured == piece && it.to == square }

    private fun allowsFork(
        after: Board,
        reply: List<Ply>,
        result: Settled,
        gains: List<PieceType>,
    ): ChessIdea? {
        val fork = fork(after, reply, result) ?: return null
        return ChessIdea(
            ChessIdeaKind.ALLOWS_FORK,
            reply.first().uci,
            reply.first().check,
            piece = fork.taken,
            forPawn = gains.isNotEmpty(),
            targets = fork.targets,
        )
    }

    private fun missedCapture(
        before: Board,
        played: String,
        best: List<Ply>,
        result: Settled,
    ): ChessIdea? {
        val capture = best.first()
        val piece = capture.captured?.takeIf { it != PieceType.PAWN } ?: return null
        val move = Move(capture.uci, before.sideToMove)
        // Taken, only with the wrong piece: that is not a capture overlooked.
        if (Move(played, before.sideToMove).to == move.to) return null
        if (exchange(before, move) < MIN_MATERIAL) return null
        return ChessIdea(ChessIdeaKind.MISSED_CAPTURE, capture.uci, capture.check, piece, move.to, result.lost.isNotEmpty())
    }

    private fun missedFork(
        before: Board,
        best: List<Ply>,
        result: Settled,
    ): ChessIdea? {
        val fork = fork(before, best, result) ?: return null
        return ChessIdea(
            ChessIdeaKind.MISSED_FORK,
            best.first().uci,
            best.first().check,
            piece = fork.taken,
            forPawn = result.lost.isNotEmpty(),
            targets = fork.targets,
        )
    }

    private data class Fork(
        val taken: PieceType,
        val targets: List<PieceType>,
    )

    /**
     * A quiet first move after which the moved piece attacks two targets, cannot be taken without loss, and itself
     * takes one of them next.
     */
    private fun fork(
        board: Board,
        line: List<Ply>,
        result: Settled,
    ): Fork? {
        val first = line.first()
        if (first.captured != null || result.plies < 3) return null
        val attacker = board.sideToMove
        val forked = Board().apply { loadFromFen(board.fen) }
        val move = Move(first.uci, attacker)
        forked.doMove(move)
        val forker = forked.getPiece(move.to)
        if (forked.legalMoves().any { it.to == move.to && exchange(forked, it) > 0 }) return null
        val targets = attackedTargets(forked, move.to, forker)
        val next = line[2]
        val taken = next.captured ?: return null
        val takesTarget = Move(next.uci, attacker).from == move.to && targets.any { it.first == next.to && it.second == taken }
        if (targets.size < 2 || !takesTarget) return null
        return Fork(taken, targets.map { it.second }.sortedByDescending { if (it == PieceType.KING) Int.MAX_VALUE else value(it) })
    }

    /** Enemy pieces worth attacking from [from]: the king, a more valuable piece, or one nobody defends. */
    private fun attackedTargets(
        board: Board,
        from: Square,
        attacker: Piece,
    ): List<Pair<Square, PieceType>> =
        Square.values().filter { it != Square.NONE }.mapNotNull { square ->
            val target = board.getPiece(square)
            val attacked =
                target != Piece.NONE &&
                    target.pieceSide != attacker.pieceSide &&
                    board.squareAttackedBy(square, attacker.pieceSide) and from.bitboard != 0L
            val worthIt =
                attacked &&
                    target.pieceType != PieceType.PAWN &&
                    (
                        target.pieceType == PieceType.KING ||
                            value(target.pieceType) > value(attacker.pieceType) ||
                            board.squareAttackedBy(square, target.pieceSide) == 0L
                    )
            if (worthIt) square to target.pieceType else null
        }

    /**
     * What [capture] wins on its square when both sides go on taking there only while it pays, in pawns. Each side
     * takes with its least valuable piece and only with legal moves, so a pinned defender does not count.
     */
    private fun exchange(
        board: Board,
        capture: Move,
    ): Int {
        val gain = value(board.getPiece(capture.to).pieceType)
        if (gain == 0) return 0
        val next = Board().apply { loadFromFen(board.fen) }
        // Turned boards have no history, so the move is applied without the full legality check.
        next.doMove(capture)
        val answer = next.legalMoves().filter { it.to == capture.to }.minByOrNull { value(next.getPiece(it.from).pieceType) }
        return gain - if (answer == null) 0 else maxOf(0, exchange(next, answer))
    }

    private data class Ply(
        val uci: String,
        val to: Square,
        val captured: PieceType?,
        val promotedTo: PieceType?,
        val check: Boolean,
    )

    private fun replay(
        start: Board,
        moves: List<String>,
    ): List<Ply> {
        val board = Board().apply { loadFromFen(start.fen) }
        return moves.map { uci ->
            val move = Move(uci, board.sideToMove)
            val moved = board.getPiece(move.from).pieceType
            val enPassant = moved == PieceType.PAWN && move.from.file != move.to.file && board.getPiece(move.to) == Piece.NONE
            val captured = if (enPassant) PieceType.PAWN else board.getPiece(move.to).takeIf { it != Piece.NONE }?.pieceType
            board.doMove(move)
            Ply(uci, move.to, captured, move.promotion.takeIf { it != Piece.NONE }?.pieceType, board.isKingAttacked)
        }
    }

    /**
     * Material won and lost by the player when a line has calmed down after [plies] moves.
     *
     * @property plies how many moves of the line were counted.
     * @property balance what the player gained minus what they lost, in pawns.
     * @property won the pieces the player took.
     * @property lost the pieces the player lost.
     */
    private data class Settled(
        val plies: Int,
        val balance: Int,
        val won: List<PieceType>,
        val lost: List<PieceType>,
    )

    /**
     * Counts [line] up to where two moves in a row neither take, check nor promote. Null when it never calms down, or
     * when the moves after that change the balance by a piece: then no number would be true.
     */
    private fun settled(
        line: List<Ply>,
        playerMovesFirst: Boolean,
    ): Settled? {
        val quietAt =
            (QUIET_PLIES..line.size).firstOrNull { end ->
                end - QUIET_PLIES >= 1 &&
                    line.subList(end - QUIET_PLIES, end).all { it.captured == null && it.promotedTo == null && !it.check }
            } ?: return null
        val counted = count(line.take(quietAt), playerMovesFirst)
        val whole = count(line, playerMovesFirst)
        return counted.takeIf { kotlin.math.abs(whole.balance - it.balance) < MIN_MATERIAL }
    }

    private fun count(
        line: List<Ply>,
        playerMovesFirst: Boolean,
    ): Settled {
        val (own, other) = line.withIndex().partition { (ply, _) -> (ply % 2 == 0) == playerMovesFirst }
        val gain = { plies: List<IndexedValue<Ply>> ->
            plies.sumOf { (_, ply) -> value(ply.captured) + (ply.promotedTo?.let { value(it) - 1 } ?: 0) }
        }
        return Settled(line.size, gain(own) - gain(other), own.mapNotNull { it.value.captured }, other.mapNotNull { it.value.captured })
    }

    private fun value(piece: PieceType?): Int =
        when (piece) {
            PieceType.PAWN -> 1
            PieceType.KNIGHT, PieceType.BISHOP -> 3
            PieceType.ROOK -> 5
            PieceType.QUEEN -> 9
            PieceType.KING, PieceType.NONE, null -> 0
        }
}
