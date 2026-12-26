package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.dto.ClusterProgressPoint
import com.chessprobe.dto.ClusterProgressResponse
import com.chessprobe.dto.ClusterProgressRow
import com.chessprobe.dto.ProgressIntervalState
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.repository.SolvedPuzzle
import com.chessprobe.repository.clustering.PositionClusterAssignmentRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.EvaluationLossPolicy
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.changeMagnitude
import com.chessprobe.service.clustering.PositionCheckReader
import com.chessprobe.service.headlineBandOf
import com.chessprobe.service.progressTrend
import com.chessprobe.service.relativeChange
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Isolation
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.server.ResponseStatusException
import java.time.Instant
import java.util.UUID

/**
 * Derives, at read time, the practice progress of cluster weaknesses over the current members of the active
 * snapshots, with losses from the same preparation verdicts as the Weakness Library. Nothing is stored against a
 * cluster id.
 */
@Service
class ClusterProgressService(
    private val accountOwnershipService: AccountOwnershipService,
    private val queryService: RecurringWeaknessQueryService,
    private val snapshotRepository: PositionClusterSnapshotRepository,
    private val assignmentRepository: PositionClusterAssignmentRepository,
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val eventRepository: PuzzleSchedulingEventRepository,
    private val checkReader: PositionCheckReader,
    private val analysisRepository: EngineAnalysisRepository,
) {
    /**
     * One row per cluster of the active snapshots with a solved member, largest absolute change first, null change
     * last, then by type and rank. A cluster's rank is its position in the Weakness Library among those of its type;
     * one the Library cannot show, having no occurrences, is numbered after them. Reads one database snapshot, so a
     * rebuild promoted mid-request cannot split the ranked list from the members.
     *
     * @throws com.chessprobe.service.AccountNotFoundException when the account is unknown or not connected.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    fun list(
        accountId: UUID,
        principal: AuthenticatedPrincipal,
    ): List<ClusterProgressRow> {
        val account = accountOwnershipService.requireConnectedAccountForProgress(accountId, principal)
        val solved = eventRepository.findSolved(principal.appUserId, account.id)
        if (solved.isEmpty()) return emptyList()

        val clusters = clusters(account)
        val solvedPositions = solved.mapTo(mutableSetOf()) { it.positionId }
        val practised = clusters.filterValues { cluster -> cluster.positionIds.any { it in solvedPositions } }
        if (practised.isEmpty()) return emptyList()
        val occurrences = occurrences(account, practised)
        val listed = queryService.getRecurringWeaknesses(account)
        val ranks = ranks(listed.map { it.clusterId }, clusters)
        val descriptions = listed.associate { it.clusterId to it.description }

        return practised
            .map { (clusterId, cluster) ->
                row(clusterId, cluster.type, ranks.getValue(clusterId), timeline(occurrences.getValue(clusterId), solved))
                    .copy(description = descriptions[clusterId])
            }.sortedWith(ORDER)
    }

    /**
     * The baseline and one point per solve on a member for [clusterId].
     *
     * @throws ResponseStatusException 404 when [clusterId] is not in the account's active snapshots.
     */
    @Transactional(readOnly = true)
    fun detail(
        clusterId: UUID,
        accountId: UUID,
        principal: AuthenticatedPrincipal,
    ): ClusterProgressResponse {
        val account = accountOwnershipService.requireConnectedAccountForProgress(accountId, principal)
        val cluster =
            clusters(account)[clusterId]
                ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "Cluster $clusterId not found")
        val solved = eventRepository.findSolved(principal.appUserId, account.id)
        val timeline = timeline(occurrences(account, mapOf(clusterId to cluster)).getValue(clusterId), solved)
        val intervals = timeline.intervals

        return ClusterProgressResponse(
            clusterId = clusterId,
            baseline =
                timeline.baseline
                    .mapNotNull { it.playedAt }
                    .minOrNull()
                    ?.let { point(it, timeline.baseline) },
            points = intervals.mapIndexed { index, interval -> point(timeline.startedAt[index], interval) },
            currentIntervalState =
                when {
                    intervals.isEmpty() -> ProgressIntervalState.NO_CHECKPOINT
                    evaluated(intervals.last()).isEmpty() -> ProgressIntervalState.OPEN_AWAITING_EVIDENCE
                    else -> ProgressIntervalState.MEASURED_OPEN
                },
            undatedExcluded = timeline.undated,
        )
    }

    private fun row(
        clusterId: UUID,
        clusterType: ClusterType,
        rank: Int,
        timeline: Timeline,
    ): ClusterProgressRow {
        val evaluated = evaluated(timeline.all)
        val band = if (evaluated.isEmpty()) null else headlineBandOf(evaluated.map { it.severity })
        val before = evaluated(timeline.baseline)
        val latest =
            timeline.intervals
                .map(::evaluated)
                .lastOrNull { it.isNotEmpty() }
                .orEmpty()
        val rateBefore = rateAtLeast(before, band)
        val rateNow = rateAtLeast(latest, band)
        val change = relativeChange(rateBefore, rateNow)

        return ClusterProgressRow(
            clusterId = clusterId,
            clusterType = clusterType,
            rank = rank,
            headlineBand = band,
            rateBefore = rateBefore,
            rateNow = rateNow,
            change = change,
            trend = progressTrend(change, games(before), games(latest)),
            gamesBefore = games(before),
            gamesAfter = games(latest),
            evaluatedOccurrences = evaluated.size,
            unevaluatedOccurrences = timeline.all.size - evaluated.size,
            undatedExcluded = timeline.undated,
        )
    }

    private fun clusters(account: ChessAccount): Map<UUID, Cluster> {
        val snapshots =
            snapshotRepository
                .findAllByAccountIdAndStatus(account.id, PositionClusterSnapshotStatus.ACTIVE)
                .associateBy { it.id }
        if (snapshots.isEmpty()) return emptyMap()
        return assignmentRepository
            .findClustered(snapshots.keys)
            .groupBy { requireNotNull(it.clusterId) }
            .mapValues { (_, assigned) ->
                val snapshot = snapshots.getValue(assigned.first().id.snapshotId)
                Cluster(
                    snapshot.clusterType,
                    checkReader.effectiveHash(snapshot.configHash),
                    snapshot.preparationDepth,
                    assigned.mapTo(mutableSetOf()) { it.id.positionId },
                )
            }
    }

    private fun ranks(
        listed: List<UUID>,
        clusters: Map<UUID, Cluster>,
    ): Map<UUID, Int> {
        val unlisted = (clusters.keys - listed.toSet()).sortedBy { it.toString() }
        return (listed + unlisted)
            .groupBy { clusters.getValue(it).type }
            .values
            .flatMap { sameType -> sameType.mapIndexed { index, id -> id to index + 1 } }
            .toMap()
    }

    /** Each cluster's occurrences, judged by the verdicts of its own configuration. */
    private fun occurrences(
        account: ChessAccount,
        clusters: Map<UUID, Cluster>,
    ): Map<UUID, List<Occurrence>> {
        val positionIds = clusters.values.flatMapTo(mutableSetOf()) { it.positionIds }
        if (positionIds.isEmpty()) return clusters.mapValues { emptyList() }
        val rows = occurrenceRepository.findProgressRows(account.id, positionIds)
        val playedMoves =
            rows.groupBy { it.positionId }.mapValues { (_, played) -> played.mapTo(mutableSetOf()) { it.movePlayed } }
        val analyses = analysisRepository.findByPositionIdInWithMoveEvaluations(positionIds).associateBy { it.position.id }
        val checks =
            clusters.values
                .associate { it.configHash to it.preparationDepth }
                .mapValues { (hash, depth) -> checkReader.read(hash, depth, playedMoves, analyses) }
        val byPosition = rows.groupBy { it.positionId }
        return clusters.mapValues { (_, cluster) ->
            cluster.positionIds.flatMap { byPosition[it].orEmpty() }.map {
                val loss = checks.getValue(cluster.configHash)[it.positionId]?.losses?.get(it.movePlayed)
                Occurrence(
                    positionId = it.positionId,
                    playerColor = it.playerColor,
                    gameId = it.gameId,
                    playedAt = it.playedAt,
                    evalLoss = loss,
                    severity = EvaluationLossPolicy.classify(loss),
                )
            }
        }
    }

    /** A solve counts for occurrences of its own colour; without one every dated occurrence stays in the baseline. */
    private fun timeline(
        members: List<Occurrence>,
        solved: List<SolvedPuzzle>,
    ): Timeline {
        val positionIds = members.mapTo(mutableSetOf()) { it.positionId }
        val colors = members.mapTo(mutableSetOf()) { it.playerColor }
        // `solved` is oldest first.
        val checkpoints = solved.filter { it.positionId in positionIds && it.playerColor in colors }
        val firstSolveByColor = checkpoints.groupBy { it.playerColor }.mapValues { it.value.first().occurredAt }

        val baseline = mutableListOf<Occurrence>()
        val intervals = checkpoints.map { mutableListOf<Occurrence>() }
        members.forEach { occurrence ->
            val playedAt = occurrence.playedAt ?: return@forEach
            val firstSolve = firstSolveByColor[occurrence.playerColor]
            if (firstSolve == null || playedAt.isBefore(firstSolve)) {
                baseline.add(occurrence)
            } else {
                intervals[checkpoints.indexOfLast { !it.occurredAt.isAfter(playedAt) }].add(occurrence)
            }
        }

        return Timeline(
            baseline = baseline,
            intervals = intervals,
            startedAt = checkpoints.map { it.occurredAt },
            undated = members.count { it.playedAt == null },
        )
    }

    private fun evaluated(occurrences: List<Occurrence>): List<Occurrence> =
        occurrences.filter { it.severity != EvaluationLossSeverity.UNEVALUATED }

    private fun games(occurrences: List<Occurrence>): Int = occurrences.distinctBy { it.gameId }.size

    private fun rateAtLeast(
        evaluated: List<Occurrence>,
        band: EvaluationLossSeverity?,
    ): Double? =
        if (band == null || evaluated.isEmpty()) {
            null
        } else {
            evaluated.count { it.severity >= band } * PERCENT / evaluated.size
        }

    private fun point(
        startedAt: Instant,
        occurrences: List<Occurrence>,
    ): ClusterProgressPoint {
        val evaluated = evaluated(occurrences)

        fun share(severity: EvaluationLossSeverity): Double? =
            if (evaluated.isEmpty()) null else evaluated.count { it.severity == severity } * PERCENT / evaluated.size

        return ClusterProgressPoint(
            startedAt = startedAt,
            inaccuracyRate = share(EvaluationLossSeverity.INACCURACY),
            mistakeRate = share(EvaluationLossSeverity.MISTAKE),
            blunderRate = share(EvaluationLossSeverity.BLUNDER),
            playedWellRate = share(EvaluationLossSeverity.NO_CONCERN),
            evaluatedOccurrences = evaluated.size,
            games = games(evaluated),
        )
    }

    private data class Occurrence(
        val positionId: UUID,
        val playerColor: String,
        val gameId: UUID,
        val playedAt: Instant?,
        val evalLoss: Double?,
        val severity: EvaluationLossSeverity,
    )

    private class Cluster(
        val type: ClusterType,
        val configHash: String,
        val preparationDepth: Int?,
        val positionIds: Set<UUID>,
    )

    private class Timeline(
        val baseline: List<Occurrence>,
        val intervals: List<List<Occurrence>>,
        val startedAt: List<Instant>,
        val undated: Int,
    ) {
        val all: List<Occurrence> = baseline + intervals.flatten()
    }

    private companion object {
        const val PERCENT = 100.0

        val ORDER: Comparator<ClusterProgressRow> =
            compareBy<ClusterProgressRow, Long?>(nullsLast(reverseOrder())) { changeMagnitude(it.change) }
                .thenBy { it.clusterType }
                .thenBy { it.rank }
    }
}
