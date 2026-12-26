package com.chessprobe.service.weakness

import com.chessprobe.domain.CommunityPatternClassification
import com.chessprobe.domain.GamePhase
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.dto.RecurringWeaknessResponse
import com.chessprobe.dto.WeaknessTraits
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.ObjectiveWeaknessAnalyzer
import com.github.bhlangonijr.chesslib.Board
import com.github.bhlangonijr.chesslib.Piece
import com.github.bhlangonijr.chesslib.PieceType
import com.github.bhlangonijr.chesslib.move.Move
import org.springframework.stereotype.Component
import java.util.UUID

/** Counts what the mistake positions of each weakness have in common, from the lines preparation already stored. */
@Component
class WeaknessTraitReader(
    private val artifactRepository: PositionContinuationArtifactRepository,
) {
    private val analyzer = ObjectiveWeaknessAnalyzer()

    /** The better move of one position. */
    private data class BetterMove(
        val piece: PieceType,
        val capture: Boolean,
        val check: Boolean,
        val forcesMate: Boolean,
    )

    /** The responses of [clusters], in order, each confirmed weakness with its [WeaknessTraits]. */
    internal fun describe(clusters: List<RankedCluster>): List<RecurringWeaknessResponse> {
        val confirmed = clusters.filter { it.weakness.classification == CommunityPatternClassification.RECURRING_WEAKNESS }
        val betterMoves =
            confirmed.groupBy { it.configHash }.mapValues { (hash, same) -> betterMoves(hash, same.flatMap { it.mistakes }) }
        return clusters.map { cluster ->
            if (cluster in confirmed) {
                cluster.weakness.copy(traits = traits(cluster.mistakes, betterMoves.getValue(cluster.configHash)))
            } else {
                cluster.weakness
            }
        }
    }

    private fun traits(
        mistakes: List<PositionOccurrence>,
        betterMoves: Map<UUID, BetterMove>,
    ): WeaknessTraits {
        val better = mistakes.mapNotNull { betterMoves[it.position.id] }
        return WeaknessTraits(
            phases = mistakes.groupingBy { GamePhase.valueOf(analyzer.classifyPhase(it.position.fen, it.plyNumber)) }.eachCount(),
            betterMoveCount = better.size,
            betterMovePieces = better.groupingBy { it.piece.name }.eachCount(),
            betterMoveCaptures = better.count { it.capture },
            betterMoveChecks = better.count { it.check },
            missedForcedMates = better.count { it.forcesMate },
        )
    }

    private fun betterMoves(
        configHash: String,
        mistakes: List<PositionOccurrence>,
    ): Map<UUID, BetterMove> {
        val fens = mistakes.associate { it.position.id to it.position.fen }
        return fens.keys
            .chunked(ID_CHUNK)
            .flatMap { artifactRepository.findByPositionIdInAndConfigHash(it, configHash) }
            .mapNotNull { line -> betterMove(fens.getValue(line.positionId), line)?.let { line.positionId to it } }
            .toMap()
    }

    /** Null when no line is stored for the position. */
    private fun betterMove(
        fen: String,
        line: PositionContinuationArtifact,
    ): BetterMove? {
        val uci = line.nominalMoves?.substringBefore(' ')?.takeIf { it.isNotBlank() } ?: return null
        val board = Board().apply { loadFromFen(fen) }
        val move = Move(uci, board.sideToMove)
        val piece = board.getPiece(move.from).pieceType ?: return null
        val enPassant = piece == PieceType.PAWN && move.from.file != move.to.file
        val capture = board.getPiece(move.to) != Piece.NONE || enPassant
        board.doMove(move)
        return BetterMove(piece, capture, check = board.isKingAttacked, forcesMate = (line.bestEvalMate ?: 0) > 0)
    }

    private companion object {
        const val ID_CHUNK = 10_000
    }
}
