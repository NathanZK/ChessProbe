package com.chessprobe.dto

import com.chessprobe.domain.CommunityPatternClassification
import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.GamePhase
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.ClusterType
import com.fasterxml.jackson.annotation.JsonInclude
import java.time.Instant
import java.util.UUID

/**
 * Body of `POST /api/weaknesses/recurring/discover`: selects the account and what to build.
 *
 * Without [clusterType] both types are built. Without [rebuild] a type that already has an active snapshot is reused;
 * with it the targeted types are generated again and replace the old clusters only once the job completes.
 */
data class RecurringDiscoveryRequest(
    val accountId: UUID? = null,
    val username: String? = null,
    val clusterType: ClusterType? = null,
    val rebuild: Boolean = false,
)

/**
 * State of a recurring-weakness discovery job, returned when it starts, when polled and when cancelled.
 *
 * [status] is a [com.chessprobe.domain.DiscoveryJobStatus] name and [stage] a [com.chessprobe.domain.DiscoveryStage]
 * name; [progressPercent] runs from 0 to 100. [warningMessage] is set when the job completed on partial data.
 * [failedClusterTypes] lists the types whose clusters this job could not replace; they keep their previous ones.
 * [finishedClusterTypes] lists the types whose new (or reused) clusters are already served, even if the job is later
 * cancelled or fails; [currentClusterType] is the type being built now, null otherwise.
 */
data class RecurringDiscoveryJobResponse(
    val jobId: UUID,
    val accountId: UUID,
    val status: String,
    val progressPercent: Int,
    val stage: String,
    val errorMessage: String? = null,
    val warningMessage: String? = null,
    val createdAt: Instant,
    val updatedAt: Instant,
    val failedClusterTypes: List<ClusterType> = emptyList(),
    val finishedClusterTypes: List<ClusterType> = emptyList(),
    val currentClusterType: ClusterType? = null,
    /**
     * Returned only in the response that starts a guest job. The guest sends it back in the
     * `X-Discovery-Job-Token` header to poll or cancel that job.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    val guestAccessToken: String? = null,
) {
    override fun toString(): String =
        "RecurringDiscoveryJobResponse(jobId=$jobId, accountId=$accountId, status=$status, stage=$stage, " +
            "progressPercent=$progressPercent, guestAccessToken=${if (guestAccessToken == null) "null" else "[REDACTED]"})"
}

/**
 * One cluster of the active snapshots, as listed by `GET /api/weaknesses/recurring`, with what its evidence says in
 * [classification].
 *
 * A mistake is a move losing 0.30 pawns or more by the preparation verdicts. A member position is a mistake position
 * when a played move is one, played well when some move has a loss and none is a mistake, and unevaluated otherwise;
 * [pendingPositionCount] counts positions still waiting for a verdict. [mistakeGamesCount] counts the games in which a
 * mistake was played. [mistakeCount], [evaluatedOccurrences] and [unevaluatedOccurrences] count occurrences.
 *
 * The map-valued fields are keyed by [EvaluationLossSeverity] name: [evalLossDistribution] counts positions by their
 * worst move, `UNEVALUATED` included, and [evalLossPercentages] the four evaluated bands as percentages (0-100,
 * unrounded) of the evaluated positions. [meanMistakeLoss] is the mean of the mistake positions' worst losses, in
 * pawns, and [criticality] its band. [mistakePositionPercentage], [rates], [evalLossPercentages], [meanMistakeLoss]
 * and [criticality] are null unless the cluster is a `RECURRING_WEAKNESS`.
 * [playablePositionCount] counts practisable positions. [traits] and [description] are null unless a
 * `RECURRING_WEAKNESS`.
 */
data class RecurringWeaknessResponse(
    val clusterId: UUID,
    val clusterType: ClusterType,
    val representativeFen: String,
    val memberPositionCount: Int,
    val totalOccurrences: Int,
    val distinctGamesCount: Int,
    val classification: CommunityPatternClassification,
    val mistakePositionCount: Int,
    val playedWellPositionCount: Int,
    val unevaluatedPositionCount: Int,
    val pendingPositionCount: Int,
    val mistakeGamesCount: Int,
    val mistakePositionPercentage: Double?,
    val mistakeCount: Int,
    val rates: ErrorRates?,
    val evaluatedOccurrences: Int,
    val unevaluatedOccurrences: Int,
    val evalLossDistribution: Map<String, Int>,
    val evalLossPercentages: Map<String, Double>?,
    val meanMistakeLoss: Double?,
    val criticality: EvaluationLossSeverity?,
    val timeControlDecisionStats: List<TimeControlDecisionStats>,
    val playablePositionCount: Int,
    val results: ClusterResults,
    val formatBreakdown: Map<String, Int>,
    val traits: WeaknessTraits? = null,
    val description: WeaknessDescription? = null,
)

/**
 * What the mistake positions of a weakness have in common, as counts of positions. [phases] is the stage of the game
 * each was last reached in. The other fields describe the engine's better move at preparation depth in the
 * [betterMoveCount] positions with a stored line: the piece it moves ([betterMovePieces], `PAWN` to `KING`), whether it
 * captures or gives check, and whether it forces mate.
 */
data class WeaknessTraits(
    val phases: Map<GamePhase, Int>,
    val betterMoveCount: Int,
    val betterMovePieces: Map<String, Int>,
    val betterMoveCaptures: Int,
    val betterMoveChecks: Int,
    val missedForcedMates: Int,
)

/**
 * What a weakness's mistake positions have in common, one occurrence (the newest) per position. [phase] and
 * [playerColor] (`WHITE` or `BLACK`) are null unless at least two thirds of them share one; [typicalMove] is, if they lie around it, the median
 * full-move number. It states facts about where the mistakes happen, not why.
 */
data class WeaknessDescription(
    val phase: GamePhase?,
    val playerColor: String?,
    val typicalMove: Int?,
)

/**
 * Share of evaluated positions in each error band, as percentages from 0 to 100, unrounded: [inaccuracy] loses 0.30
 * to under 0.80 pawns, [mistake] 0.80 to under 1.50 and [blunder] 1.50 or more.
 */
data class ErrorRates(
    val inaccuracy: Double,
    val mistake: Double,
    val blunder: Double,
)

/**
 * Think time in one time control. [occurrences] counts those with a clock reading, [averageDecisionTimeMs] is their
 * mean in milliseconds and [decisionSeverity] classifies that mean.
 */
data class TimeControlDecisionStats(
    val timeControl: TimeControl,
    val occurrences: Int,
    val averageDecisionTimeMs: Long,
    val decisionSeverity: DecisionSeverity,
)

/**
 * Results, from the account's side, of the games where any member position occurred, each game counted once; games
 * without a usable result are left out. [scoreRate] is wins plus half the draws as a percentage (0-100), or null when
 * no game has a result.
 */
data class ClusterResults(
    val wins: Int,
    val draws: Int,
    val losses: Int,
    val scoreRate: Double?,
)

/**
 * Whether one cluster type has an active snapshot ([built], even with no cluster) and when it completed.
 * [preparationDepth] is the depth it was built at, null when not built or built before that was recorded. [current] is
 * true when it was built under the configuration the account's positions are prepared with now; nothing goes on judging
 * the moves of one that was not.
 */
data class ClusterTypeFreshness(
    val built: Boolean,
    val completedAt: Instant?,
    val preparationDepth: Int?,
    val current: Boolean,
)

/**
 * How current an account's clusters are. [built] is true only when every type is built; [completedAt] is then the
 * older completion time and [newGames] the imported games not included in that older snapshot. Both are null
 * otherwise. [interrupted] is true when the newest build of some type was cut off by a restart.
 */
data class ClusterFreshnessResponse(
    val types: Map<ClusterType, ClusterTypeFreshness>,
    val built: Boolean,
    val completedAt: Instant?,
    val newGames: Int?,
    val interrupted: Boolean,
)

/**
 * One member position of a cluster, with every time the user played it.
 *
 * [occurrences] is newest first, undated last, and holds [occurrenceCount] entries. [headlineBand] is the most severe
 * band among the evaluated ones (null when none is evaluated). [movePlayed], [evalLoss], [mistakeSeverity],
 * [decisionTimeMs], [gameId] and the other per-game fields describe the newest occurrence. Losses and severities come
 * from the preparation verdicts; [targetMove] and [acceptableMoves] from the depth-16 analysis. [practisable] is true
 * when that analysis has a best move and finds an error in a move played here. [representedPositionCount] counts this
 * row and the near-copies from the same games folded into it. Losses are in pawns,
 * [decisionTimeMs] in milliseconds, and [moveNumber] is the full-move number derived from [plyNumber].
 */
data class ClusterMemberPositionDto(
    val positionId: UUID,
    val fen: String,
    val playerColor: String,
    val movePlayed: String,
    val targetMove: String? = null,
    val acceptableMoves: List<AcceptableMove>? = null,
    val evalLoss: Double? = null,
    val mistakeSeverity: EvaluationLossSeverity = EvaluationLossSeverity.UNEVALUATED,
    val decisionTimeMs: Long? = null,
    val decisionSeverity: DecisionSeverity = DecisionSeverity.UNKNOWN,
    val timeControl: String? = null,
    val gameId: UUID,
    val platformGameId: String,
    val plyNumber: Int,
    val moveNumber: Int = (plyNumber + 1) / 2,
    val occurrenceCount: Int = 1,
    val lastPlayedAt: Instant? = null,
    val headlineBand: EvaluationLossSeverity? = null,
    val occurrences: List<ClusterOccurrenceDto> = emptyList(),
    val evaluatedOccurrenceCount: Int = 0,
    val mistakeOccurrenceCount: Int = 0,
    val representedPositionCount: Int = 1,
    val practisable: Boolean = false,
)

/**
 * One time a member position was played. [playedAt] is null when the game has no date, [evalLoss] (pawns) null when
 * the move is not evaluated, in which case [severity] is `UNEVALUATED`. [gameAnalysed] is true when the game's analysis
 * status is `ANALYZED` now (the same rule as a position occurrence's `gameAnalysed`).
 */
data class ClusterOccurrenceDto(
    val gameId: UUID,
    val platformGameId: String,
    val plyNumber: Int,
    val playedAt: Instant?,
    val movePlayed: String,
    val evalLoss: Double?,
    val severity: EvaluationLossSeverity,
    val gameAnalysed: Boolean = false,
)

/**
 * One page of a cluster's member positions, from `GET /api/weaknesses/recurring/{clusterId}/positions`; [page] is
 * zero-based. Only mistake positions are listed and [totalElements] counts the rows after near-copies are folded;
 * the three position counts cover the whole cluster, and so does [withdrawnPositionIds]: the positions that preparation
 * called a mistake and a deeper analysis did not confirm.
 */
data class ClusterMemberPositionsResponse(
    val page: Int,
    val size: Int,
    val totalElements: Long,
    val totalPages: Int,
    val hasNext: Boolean,
    val positions: List<ClusterMemberPositionDto>,
    val mistakePositionCount: Int = 0,
    val playedWellPositionCount: Int = 0,
    val unevaluatedPositionCount: Int = 0,
    val withdrawnPositionIds: List<UUID> = emptyList(),
)
