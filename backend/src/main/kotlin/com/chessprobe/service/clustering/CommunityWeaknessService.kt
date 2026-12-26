package com.chessprobe.service.clustering

import com.chessprobe.domain.CommunityPatternClassification
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.PracticalOutcome
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.PositionCluster
import com.chessprobe.dto.ClusterResults
import com.chessprobe.dto.ErrorRates
import com.chessprobe.dto.TimeControlDecisionStats
import com.chessprobe.service.DecisionTimingPolicy
import com.chessprobe.service.EvaluationLossPolicy
import com.chessprobe.service.GameOutcomeNormalizer
import org.springframework.stereotype.Service
import java.math.BigDecimal
import java.math.MathContext
import java.util.UUID
import kotlin.math.roundToLong

/**
 * State, mistake, timing, result and format statistics of a cluster's member positions and all their occurrences.
 *
 * A mistake is a move losing 0.30 pawns or more by the preparation verdicts. A position is judged by its worst
 * evaluated move, so shares count positions; the `Occurrences` fields and [mistakeCount] count moves.
 */
data class CommunityWeaknessProfile(
    /** Profiled [PositionCluster]. */
    val clusterId: UUID,
    /** Number of distinct positions in the cluster. */
    val memberPositionCount: Int,
    /** Occurrences of member positions across the user's games. */
    val totalOccurrences: Int,
    /** Distinct games the occurrences come from. */
    val distinctGamesCount: Int,
    /** See [CommunityPatternClassification]. */
    val classification: CommunityPatternClassification,
    /** Positions with a mistake. */
    val mistakePositionCount: Int,
    /** Positions with an evaluated move and no mistake. */
    val playedWellPositionCount: Int,
    /** Positions with no evaluated move. */
    val unevaluatedPositionCount: Int,
    /** Positions with a played move still waiting for its verdict, whatever their result so far. */
    val pendingPositionCount: Int,
    /** Distinct games in which a mistake move was played. */
    val mistakeGamesCount: Int,
    /** Mistake positions as a percentage of mistake and played-well ones; null unless a weakness. */
    val mistakePositionPercentage: Double?,
    /** Number of occurrences that are mistakes. */
    val mistakeCount: Int,
    /** Error band shares of the evaluated positions; null unless a weakness. */
    val rates: ErrorRates?,
    /** Occurrences whose move has a loss. */
    val evaluatedOccurrences: Int,
    /** Occurrences whose move has none. */
    val unevaluatedOccurrences: Int,
    /** Position count per severity of the worst move, with every [EvaluationLossSeverity] present. */
    val evalLossDistribution: Map<EvaluationLossSeverity, Int>,
    /** The four evaluated severities as percentages (0-100, unrounded) of evaluated positions; null unless a weakness. */
    val evalLossPercentages: Map<EvaluationLossSeverity, Double>?,
    /** Mean of the mistake positions' worst losses, in pawns; null unless a weakness. */
    val meanMistakeLoss: Double?,
    /** Band of [meanMistakeLoss]. */
    val criticality: EvaluationLossSeverity?,
    /** Average think time per known time control, over occurrences with a clock reading. */
    val timeControlDecisionStats: List<TimeControlDecisionStats>,
    /** Results of the distinct games, from the account's side. */
    val results: ClusterResults,
    /** Occurrence count per time-control name, `UNKNOWN` when the game's time control is unrecognised. */
    val formatBreakdown: Map<String, Int>,
)

/** Turns a cluster's member occurrences into a [CommunityWeaknessProfile]. Pure computation; no persistence. */
@Service
class CommunityWeaknessService(
    private val decisionTimingPolicy: DecisionTimingPolicy,
    private val gameOutcomeNormalizer: GameOutcomeNormalizer,
) {
    /**
     * Profiles [cluster] from [memberOccurrences], judging each position by its entry in [checks], which must hold
     * one for every occurring position. [accountUsername] is the player whose side game results are read from.
     */
    fun profileCommunity(
        cluster: PositionCluster,
        memberOccurrences: List<PositionOccurrence>,
        checks: Map<UUID, PositionCheck>,
        accountUsername: String,
    ): CommunityWeaknessProfile {
        val positions = memberOccurrences.map { it.position.id }.distinct().map { checks.getValue(it) }
        val losses = memberOccurrences.map { it to checks.getValue(it.position.id).losses[it.movePlayed] }
        val mistakes = losses.filter { (_, loss) -> loss != null && loss >= EvaluationLossPolicy.THRESHOLD_INACCURACY }
        val mistakePositions = positions.filter { it.result == PositionCheckResult.MISTAKE }
        val playedWell = positions.count { it.result == PositionCheckResult.PLAYED_WELL }
        val pending = positions.count { it.pending }
        val mistakeGames = mistakes.distinctBy { it.first.game.id }.size
        val classification = classify(mistakePositions.size, mistakeGames, pending)
        val confirmed = classification == CommunityPatternClassification.RECURRING_WEAKNESS

        val severities = positions.map { EvaluationLossPolicy.classify(it.worstLoss) }
        val distribution = EvaluationLossSeverity.entries.associateWith { s -> severities.count { it == s } }
        val judged = mistakePositions.size + playedWell
        val percentages =
            distribution
                .filterKeys { it != EvaluationLossSeverity.UNEVALUATED }
                .mapValues { (_, count) -> count * PERCENT / judged }
                .takeIf { confirmed }
        val meanMistakeLoss = if (confirmed) meanErrorLoss(mistakePositions.mapNotNull { it.worstLoss }) else null

        return CommunityWeaknessProfile(
            clusterId = cluster.id,
            memberPositionCount = cluster.size,
            totalOccurrences = memberOccurrences.size,
            distinctGamesCount = memberOccurrences.distinctBy { it.game.id }.size,
            classification = classification,
            mistakePositionCount = mistakePositions.size,
            playedWellPositionCount = playedWell,
            unevaluatedPositionCount = positions.size - judged,
            pendingPositionCount = pending,
            mistakeGamesCount = mistakeGames,
            mistakePositionPercentage = if (confirmed) mistakePositions.size * PERCENT / judged else null,
            mistakeCount = mistakes.size,
            rates =
                percentages?.let {
                    ErrorRates(
                        inaccuracy = it.getValue(EvaluationLossSeverity.INACCURACY),
                        mistake = it.getValue(EvaluationLossSeverity.MISTAKE),
                        blunder = it.getValue(EvaluationLossSeverity.BLUNDER),
                    )
                },
            evaluatedOccurrences = losses.count { it.second != null },
            unevaluatedOccurrences = losses.count { it.second == null },
            evalLossDistribution = distribution,
            evalLossPercentages = percentages,
            meanMistakeLoss = meanMistakeLoss,
            criticality = meanMistakeLoss?.let { EvaluationLossPolicy.classify(it) },
            timeControlDecisionStats = decisionStats(memberOccurrences),
            results = results(memberOccurrences, accountUsername),
            formatBreakdown = formatBreakdown(memberOccurrences),
        )
    }

    private fun classify(
        mistakePositions: Int,
        mistakeGames: Int,
        pendingPositions: Int,
    ): CommunityPatternClassification =
        when {
            mistakePositions >= MIN_MISTAKE_POSITIONS && mistakeGames >= MIN_MISTAKE_GAMES ->
                CommunityPatternClassification.RECURRING_WEAKNESS
            pendingPositions > 0 -> CommunityPatternClassification.EVALUATION_INCOMPLETE
            else -> CommunityPatternClassification.INSUFFICIENT_EVIDENCE
        }

    private fun decisionStats(occurrences: List<PositionOccurrence>): List<TimeControlDecisionStats> =
        occurrences
            .mapNotNull { occ ->
                val timeControl = TimeControl.fromExternal(occ.game.timeControl) ?: return@mapNotNull null
                occ.decisionTimeMs?.let { timeControl to it }
            }.groupBy({ it.first }, { it.second })
            .toSortedMap()
            .map { (timeControl, times) ->
                val average = times.average().roundToLong()
                TimeControlDecisionStats(timeControl, times.size, average, decisionTimingPolicy.classify(timeControl, average))
            }

    private fun results(
        occurrences: List<PositionOccurrence>,
        accountUsername: String,
    ): ClusterResults {
        val outcomes =
            occurrences
                .distinctBy { it.game.id }
                .mapNotNull { gameOutcomeNormalizer.normalize(it.game, it.playerColor, accountUsername).outcome }
        val wins = outcomes.count { it == PracticalOutcome.WIN }
        val draws = outcomes.count { it == PracticalOutcome.DRAW }
        return ClusterResults(
            wins = wins,
            draws = draws,
            losses = outcomes.size - wins - draws,
            scoreRate = if (outcomes.isEmpty()) null else (wins + draws / 2.0) * PERCENT / outcomes.size,
        )
    }

    private fun formatBreakdown(occurrences: List<PositionOccurrence>): Map<String, Int> =
        occurrences.groupingBy { TimeControl.fromExternal(it.game.timeControl)?.name ?: "UNKNOWN" }.eachCount()

    /** What confirms a weakness, and the unit constant for percentage fields. */
    private companion object {
        const val MIN_MISTAKE_POSITIONS = 10
        const val MIN_MISTAKE_GAMES = 2
        const val PERCENT = 100.0
    }
}

/** Mean of the losses that are errors (inaccuracy or worse), in pawns; null without one. */
internal fun meanErrorLoss(losses: List<Double>): Double? {
    val errors = losses.filter { it.isFinite() && it >= EvaluationLossPolicy.THRESHOLD_INACCURACY }
    if (errors.isEmpty()) return null
    // Decimal arithmetic: a binary mean of 0.7 and 0.9 can land just under the 0.80 Mistake threshold.
    return errors
        .sumOf { BigDecimal.valueOf(it) }
        .divide(BigDecimal.valueOf(errors.size.toLong()), MathContext.DECIMAL64)
        .toDouble()
}
