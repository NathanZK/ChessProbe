package com.chessprobe.service.clustering

import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.clustering.PositionMoveVerdict
import com.chessprobe.repository.clustering.PositionMoveVerdictRepository
import com.chessprobe.service.EvaluationLossPolicy
import org.springframework.stereotype.Component
import java.util.UUID

/** What the preparation verdicts say about the moves an account played in one position. */
enum class PositionCheckResult {
    /** Some played move loses 0.30 pawns or more. */
    MISTAKE,

    /** Some played move has a loss and none reaches 0.30 pawns. */
    PLAYED_WELL,

    /** No played move has a loss. */
    UNEVALUATED,
}

/**
 * One position's played moves as judged by the preparation verdicts. [losses] holds the loss in pawns of each played
 * move that has one; [pending] is true while some played move has no final verdict.
 */
class PositionCheck(
    val losses: Map<String, Double>,
    val pending: Boolean,
) {
    /** The largest loss among the played moves; null when none has one. */
    val worstLoss: Double? = losses.values.maxOrNull()

    /** Where the position stands; a mistake stays one while another move is pending. */
    val result: PositionCheckResult =
        when {
            worstLoss == null -> PositionCheckResult.UNEVALUATED
            worstLoss >= EvaluationLossPolicy.THRESHOLD_INACCURACY -> PositionCheckResult.MISTAKE
            else -> PositionCheckResult.PLAYED_WELL
        }

    /** Factory for [PositionCheck]. */
    companion object {
        /** Judges [playedMoves] from [verdicts], which all belong to one position and configuration. */
        fun of(
            playedMoves: Set<String>,
            verdicts: List<PositionMoveVerdict>,
        ): PositionCheck {
            val final = verdicts.filter { it.isFinal }.associateBy { it.move }
            val losses =
                playedMoves
                    .mapNotNull { move ->
                        final[move]
                            ?.evalLoss
                            ?.takeIf { EvaluationLossPolicy.classify(it) != EvaluationLossSeverity.UNEVALUATED }
                            ?.let { move to it }
                    }.toMap()
            return PositionCheck(losses, pending = playedMoves.any { it !in final })
        }
    }
}

/** The one reader of preparation verdicts, so every weakness view judges a position the same way. */
@Component
class PositionCheckReader(
    private val verdictRepository: PositionMoveVerdictRepository,
    private val preparedCorpus: PreparedCorpus,
) {
    /** [configHash] of a snapshot, or the default depth's for a snapshot from before it was recorded. */
    fun effectiveHash(configHash: String?): String = configHash ?: preparedCorpus.defaultConfigHash

    /** A [PositionCheck] for every position of [playedMoves], from the verdicts under [configHash] only. */
    fun read(
        configHash: String?,
        playedMoves: Map<UUID, Set<String>>,
    ): Map<UUID, PositionCheck> {
        val hash = effectiveHash(configHash)
        val verdicts =
            playedMoves.keys
                .chunked(ID_CHUNK)
                .flatMap { verdictRepository.findByPositionIdInAndConfigHash(it, hash) }
                .groupBy { it.positionId }
        return playedMoves.mapValues { (positionId, moves) -> PositionCheck.of(moves, verdicts[positionId].orEmpty()) }
    }

    private companion object {
        const val ID_CHUNK = 10_000
    }
}
