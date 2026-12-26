package com.chessprobe.service.clustering

import com.chessprobe.domain.EngineAnalysis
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
 * One position's played moves as judged by the preparation verdicts, less the mistakes a deeper analysis rejected.
 * [losses] holds the loss in pawns of each played
 * move that has one; [pending] is true while some played move has no final verdict; [calledMistake] says that the
 * verdicts alone make the position a mistake.
 */
class PositionCheck(
    val losses: Map<String, Double>,
    val pending: Boolean,
    private val calledMistake: Boolean = false,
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

    /** Whether the verdicts called this position a mistake and the deeper analysis took that back. */
    val withdrawn: Boolean = calledMistake && result != PositionCheckResult.MISTAKE

    /** Factory for [PositionCheck]. */
    companion object {
        /**
         * Judges [playedMoves] from [verdicts], which all belong to one position and configuration, searched to
         * [verdictDepth]. A mistake that a deeper [analysis] has looked at and does not confirm takes its loss.
         */
        fun of(
            playedMoves: Set<String>,
            verdicts: List<PositionMoveVerdict>,
            analysis: EngineAnalysis? = null,
            verdictDepth: Int = DynamicContinuationCoordinator.PREPARATION_DEPTH,
        ): PositionCheck {
            val deeper = analysis?.takeIf { it.depth > verdictDepth }
            val final = verdicts.filter { it.isFinal }.associateBy { it.move }
            val losses =
                playedMoves
                    .mapNotNull { move ->
                        final[move]
                            ?.evalLoss
                            ?.let { settledLoss(move, it, deeper) }
                            ?.takeIf { EvaluationLossPolicy.classify(it) != EvaluationLossSeverity.UNEVALUATED }
                            ?.let { move to it }
                    }.toMap()
            return PositionCheck(
                losses,
                pending = playedMoves.any { it !in final },
                calledMistake = playedMoves.any { (final[it]?.evalLoss ?: 0.0) >= EvaluationLossPolicy.THRESHOLD_INACCURACY },
            )
        }

        private fun settledLoss(
            move: String,
            loss: Double,
            analysis: EngineAnalysis?,
        ): Double? {
            if (loss < EvaluationLossPolicy.THRESHOLD_INACCURACY) return loss
            val deeper = analysis?.moveEvaluations?.firstOrNull { it.move == move } ?: return loss
            val confirmed = (deeper.evalLossFromBest ?: 0.0) >= EvaluationLossPolicy.THRESHOLD_INACCURACY
            return if (confirmed) loss else deeper.evalLossFromBest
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

    /**
     * A [PositionCheck] for every position of [playedMoves], from the verdicts under [configHash] only, which were
     * searched to [depth] (null: the default), and the [analyses] there are of them, by position id.
     */
    fun read(
        configHash: String?,
        depth: Int?,
        playedMoves: Map<UUID, Set<String>>,
        analyses: Map<UUID, EngineAnalysis>,
    ): Map<UUID, PositionCheck> {
        val hash = effectiveHash(configHash)
        val verdicts =
            playedMoves.keys
                .chunked(ID_CHUNK)
                .flatMap { verdictRepository.findByPositionIdInAndConfigHash(it, hash) }
                .groupBy { it.positionId }
        return playedMoves.mapValues { (positionId, moves) ->
            PositionCheck.of(
                moves,
                verdicts[positionId].orEmpty(),
                analyses[positionId],
                depth ?: DynamicContinuationCoordinator.PREPARATION_DEPTH,
            )
        }
    }

    private companion object {
        const val ID_CHUNK = 10_000
    }
}
