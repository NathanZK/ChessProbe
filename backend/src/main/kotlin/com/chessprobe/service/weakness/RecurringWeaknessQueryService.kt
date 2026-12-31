package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.CommunityPatternClassification
import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.INTERRUPTED_BUILD_MESSAGE
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.dto.AcceptableMove
import com.chessprobe.dto.ClusterFreshnessResponse
import com.chessprobe.dto.ClusterMemberPositionDto
import com.chessprobe.dto.ClusterMemberPositionsResponse
import com.chessprobe.dto.ClusterOccurrenceDto
import com.chessprobe.dto.ClusterTypeFreshness
import com.chessprobe.dto.RecurringWeaknessResponse
import com.chessprobe.dto.WeaknessDescription
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PositionClusterAssignmentRepository
import com.chessprobe.repository.clustering.PositionClusterRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.DecisionTimingPolicy
import com.chessprobe.service.EvaluationLossPolicy
import com.chessprobe.service.GameReviewReader
import com.chessprobe.service.ObjectiveWeaknessAnalyzer
import com.chessprobe.service.clustering.CommunityWeaknessProfile
import com.chessprobe.service.clustering.CommunityWeaknessService
import com.chessprobe.service.clustering.PositionCheck
import com.chessprobe.service.clustering.PositionCheckReader
import com.chessprobe.service.clustering.PositionCheckResult
import com.chessprobe.service.clustering.PreparedCorpus
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.server.ResponseStatusException
import java.time.Instant
import java.util.UUID
import kotlin.math.abs

/**
 * Reads the clusters of the ACTIVE snapshots and what their evidence says. Nothing here is cached or depends on a
 * discovery job, so results survive restarts and imports. Statistics cover every current occurrence of a cluster's
 * member positions, judged by the verdicts of the snapshot's own configuration.
 */
@Service
class RecurringWeaknessQueryService(
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val engineAnalysisRepository: EngineAnalysisRepository,
    private val snapshotRepository: PositionClusterSnapshotRepository,
    private val clusterRepository: PositionClusterRepository,
    private val assignmentRepository: PositionClusterAssignmentRepository,
    private val gameRepository: GameRepository,
    private val communityWeaknessService: CommunityWeaknessService,
    private val decisionTimingPolicy: DecisionTimingPolicy,
    private val gameReviewReader: GameReviewReader,
    private val checkReader: PositionCheckReader,
    private val preparedCorpus: PreparedCorpus,
    private val traitReader: WeaknessTraitReader,
) {
    private val objectiveWeaknessAnalyzer = ObjectiveWeaknessAnalyzer()

    /**
     * Every cluster of the account's active snapshots the account has played, both types unless [clusterType] is
     * given.
     *
     * Weaknesses come first, by mean mistake loss, highest first, then total occurrences; then those awaiting verdicts
     * and then those with insufficient evidence, each by mistake positions then member positions. Cluster id settles
     * ties. Issues a fixed number of queries whatever the number of clusters.
     */
    @Transactional(readOnly = true)
    fun getRecurringWeaknesses(
        account: ChessAccount,
        clusterType: ClusterType? = null,
    ): List<RecurringWeaknessResponse> = traitReader.describe(loadRanked(account, clusterType).clusters)

    /** [getRecurringWeaknesses] without traits, with the occurrences and analyses behind it; same order. */
    internal fun loadRanked(
        account: ChessAccount,
        clusterType: ClusterType? = null,
    ): RankedWeaknesses {
        val snapshots =
            snapshotRepository
                .findAllByAccountIdAndStatus(account.id, PositionClusterSnapshotStatus.ACTIVE)
                .filter { clusterType == null || it.clusterType == clusterType }
        if (snapshots.isEmpty()) return RankedWeaknesses(emptyList(), emptyMap())

        val snapshotIds = snapshots.map { it.id }
        val snapshotsById = snapshots.associateBy { it.id }
        val clusters = clusterRepository.findBySnapshotIdIn(snapshotIds)
        val assignments = assignmentRepository.findClustered(snapshotIds)
        val clusterIdsByPosition = assignments.groupBy({ it.id.positionId }, { it.clusterId })

        // Games, then occurrences, then analyses: each later row resolves its references from the persistence context.
        gameRepository.findClusteredGames(account.id, snapshotIds)
        val occurrencesByCluster = mutableMapOf<UUID?, MutableList<PositionOccurrence>>()
        val playedMoves = mutableMapOf<UUID, MutableSet<String>>()
        occurrenceRepository.findClusteredOccurrences(account.id, snapshotIds).forEach { occurrence ->
            playedMoves.getOrPut(occurrence.position.id) { mutableSetOf() }.add(occurrence.movePlayed)
            clusterIdsByPosition[occurrence.position.id].orEmpty().forEach {
                occurrencesByCluster.getOrPut(it) { mutableListOf() }.add(occurrence)
            }
        }
        val analyses = engineAnalysisRepository.findClusteredWithMoveEvaluations(snapshotIds).associateBy { it.position.id }
        val checksByHash =
            snapshots
                .associate { checkReader.effectiveHash(it.configHash) to it.preparationDepth }
                .mapValues { (hash, depth) -> checkReader.read(hash, depth, playedMoves, analyses) }

        val ranked =
            clusters.mapNotNull { cluster ->
                val occurrences = occurrencesByCluster[cluster.id] ?: return@mapNotNull null
                val snapshot = snapshotsById.getValue(cluster.snapshotId)
                val configHash = checkReader.effectiveHash(snapshot.configHash)
                val checks = checksByHash.getValue(configHash)
                val profile = communityWeaknessService.profileCommunity(cluster, occurrences, checks, account.username)
                val byPosition = occurrences.groupBy { it.position.id }
                val practisable =
                    byPosition
                        .filter { (id, played) -> isPractisable(checks.getValue(id), played, analyses[id]) }
                        .keys
                val mistakes = mistakesInOrder(byPosition, checks).map { (_, played) -> played.first() }
                val weakness =
                    toWeaknessResponse(
                        profile = profile,
                        snapshot = snapshot,
                        // The first row of the positions list, or the newest position when it lists none.
                        representativeFen = (mistakes.firstOrNull() ?: occurrences.first()).position.fen,
                        playablePositionCount = practisable.size,
                        description =
                            describeWeakness(mistakes, objectiveWeaknessAnalyzer)
                                .takeIf { profile.classification == CommunityPatternClassification.RECURRING_WEAKNESS },
                    )
                RankedCluster(weakness, occurrences, practisable, mistakes, configHash)
            }
        return RankedWeaknesses(ranked.sortedWith(compareBy(RANKING) { it.weakness }), analyses)
    }

    /**
     * Which cluster types are built, when, how many imported games the older snapshot does not include, and whether a
     * restart cut off the latest build. See [ClusterFreshnessResponse].
     */
    @Transactional(readOnly = true)
    fun getFreshness(account: ChessAccount): ClusterFreshnessResponse {
        val active =
            snapshotRepository
                .findAllByAccountIdAndStatus(account.id, PositionClusterSnapshotStatus.ACTIVE)
                .associateBy { it.clusterType }
        val built = active.size == ClusterType.entries.size
        val older = if (built) active.values.minByOrNull { it.completedAt ?: it.createdAt } else null
        return ClusterFreshnessResponse(
            types = ClusterType.entries.associateWith { typeFreshness(active[it], account) },
            built = built,
            completedAt = older?.completedAt,
            newGames = older?.let { gameRepository.countGamesNotInSnapshot(account.id, it.id) },
            interrupted =
                ClusterType.entries.any { type ->
                    val newest = snapshotRepository.findByAccountIdAndClusterTypeOrderBySnapshotVersionDesc(account.id, type)
                    newest.firstOrNull()?.errorMessage == INTERRUPTED_BUILD_MESSAGE
                },
        )
    }

    private fun typeFreshness(
        snapshot: PositionClusterSnapshot?,
        account: ChessAccount,
    ) = ClusterTypeFreshness(
        built = snapshot != null,
        completedAt = snapshot?.completedAt,
        preparationDepth = snapshot?.preparationDepth,
        current =
            snapshot != null &&
                checkReader.effectiveHash(snapshot.configHash) == preparedCorpus.config(account.preparationDepth).configHash,
    )

    /** Account owning the cluster's snapshot, or null if the cluster or snapshot does not exist. */
    fun getClusterAccountId(clusterId: UUID): UUID? {
        val cluster = clusterRepository.findById(clusterId).orElse(null) ?: return null
        val snapshot = snapshotRepository.findById(cluster.snapshotId).orElse(null) ?: return null
        return snapshot.accountId
    }

    /**
     * Pages through the cluster's mistake positions, each with all of its occurrences, the engine-derived target move
     * and acceptable moves (depth-16 eval loss <= 0.80 pawns). Positions are ordered by their worst loss, then their
     * newest occurrence; a position reached within four plies of an earlier row in the same game is folded into it.
     *
     * [page] is 0-based and pages the folded rows. With [playableOnly], positions that are not practisable are skipped
     * before folding. Each occurrence's `gameAnalysed` is resolved for the returned page's games only, in one batch.
     *
     * @throws ResponseStatusException 404 if the cluster is unknown, belongs to another account, or its snapshot was
     *   never promoted.
     * @throws ClusterSupersededException if a rebuild replaced the cluster's snapshot.
     */
    @Transactional(readOnly = true)
    fun getClusterPositions(
        clusterId: UUID,
        account: ChessAccount,
        page: Int = 0,
        size: Int = 20,
        playableOnly: Boolean = false,
    ): ClusterMemberPositionsResponse {
        val snapshot = requireActiveCluster(clusterId, account)

        val positionIds = assignmentRepository.findByClusterId(clusterId).map { it.positionId }.distinct()
        if (positionIds.isEmpty()) return paginatePositions(emptyList(), page, size)

        val occurrences = occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(account.id, positionIds)
        val analyses =
            engineAnalysisRepository
                .findByPositionIdInWithMoveEvaluations(positionIds.toSet())
                .associateBy { it.position.id }
        val byPosition = occurrences.groupBy { it.position.id }
        val playedMoves = byPosition.mapValues { (_, played) -> played.mapTo(mutableSetOf()) { it.movePlayed } }
        val checks = checkReader.read(snapshot.configHash, snapshot.preparationDepth, playedMoves, analyses)

        val rows =
            mistakesInOrder(byPosition, checks)
                .map { (id, played) -> toPositionRow(played, checks.getValue(id), analyses[id]) }
                .filter { !playableOnly || it.practisable }

        val paged = paginatePositions(foldNearCopies(rows), page, size)
        val gamesById = occurrences.associate { it.game.id to it.game }
        val pageGames = paged.positions.flatMap { row -> row.occurrences.map { gamesById.getValue(it.gameId) } }
        val analysed = gameReviewReader.analysedGameIds(pageGames, account)
        val results = checks.values.groupingBy { it.result }.eachCount()
        return paged.copy(
            positions =
                paged.positions.map { row ->
                    row.copy(occurrences = row.occurrences.map { it.copy(gameAnalysed = it.gameId in analysed) })
                },
            mistakePositionCount = results[PositionCheckResult.MISTAKE] ?: 0,
            playedWellPositionCount = results[PositionCheckResult.PLAYED_WELL] ?: 0,
            unevaluatedPositionCount = results[PositionCheckResult.UNEVALUATED] ?: 0,
            withdrawnPositionIds = checks.filterValues { it.withdrawn }.keys.toList(),
        )
    }

    /** The cluster's snapshot; throws unless [clusterId] is a cluster of the account's active snapshots. */
    internal fun requireActiveCluster(
        clusterId: UUID,
        account: ChessAccount,
    ): PositionClusterSnapshot {
        val cluster = clusterRepository.findById(clusterId).orElse(null) ?: throw clusterNotFound(clusterId)
        val snapshot = snapshotRepository.findById(cluster.snapshotId).orElse(null) ?: throw clusterNotFound(clusterId)
        if (snapshot.accountId != account.id) throw clusterNotFound(clusterId)
        if (snapshot.status == PositionClusterSnapshotStatus.SUPERSEDED) throw ClusterSupersededException(clusterId)
        if (snapshot.status != PositionClusterSnapshotStatus.ACTIVE) throw clusterNotFound(clusterId)
        return snapshot
    }

    private fun clusterNotFound(clusterId: UUID) = ResponseStatusException(HttpStatus.NOT_FOUND, "Cluster $clusterId not found")

    /** [played] holds one mistake position's occurrences, newest first. */
    private fun toPositionRow(
        played: List<PositionOccurrence>,
        check: PositionCheck,
        analysis: EngineAnalysis?,
    ): ClusterMemberPositionDto {
        val hasAnalysis = !analysis?.bestMove.isNullOrBlank()
        val occurrences =
            played.map { occurrence ->
                val loss = check.losses[occurrence.movePlayed]
                ClusterOccurrenceDto(
                    gameId = occurrence.game.id,
                    platformGameId = occurrence.game.platformGameId,
                    plyNumber = occurrence.plyNumber,
                    playedAt = occurrence.game.playedAt,
                    movePlayed = occurrence.movePlayed,
                    evalLoss = loss,
                    severity = EvaluationLossPolicy.classify(loss),
                )
            }
        val latest = played.first()
        val timeControl = TimeControl.fromExternal(latest.game.timeControl)

        return ClusterMemberPositionDto(
            positionId = latest.position.id,
            fen = latest.position.fen,
            playerColor = latest.playerColor,
            movePlayed = latest.movePlayed,
            targetMove = analysis?.bestMove,
            acceptableMoves = if (hasAnalysis) acceptableMoves(analysis) else null,
            evalLoss = occurrences.first().evalLoss,
            mistakeSeverity = occurrences.first().severity,
            decisionTimeMs = latest.decisionTimeMs,
            decisionSeverity =
                latest.decisionTimeMs?.let { decisionTimingPolicy.classify(timeControl, it) } ?: DecisionSeverity.UNKNOWN,
            timeControl = latest.game.timeControl?.uppercase(),
            gameId = latest.game.id,
            platformGameId = latest.game.platformGameId,
            plyNumber = latest.plyNumber,
            occurrenceCount = occurrences.size,
            lastPlayedAt = latest.game.playedAt,
            headlineBand = EvaluationLossPolicy.classify(check.worstLoss),
            occurrences = occurrences,
            evaluatedOccurrenceCount = occurrences.count { it.evalLoss != null },
            mistakeOccurrenceCount = occurrences.count { it.severity.isMistake() },
            practisable = isPractisable(check, played, analysis),
        )
    }

    /** The ranking of the list: weaknesses, then clusters awaiting verdicts, then the rest. */
    private companion object {
        val RANKING: Comparator<RecurringWeaknessResponse> =
            compareBy<RecurringWeaknessResponse> { it.classification }
                .thenByDescending { it.meanMistakeLoss }
                .thenByDescending {
                    if (it.classification == CommunityPatternClassification.RECURRING_WEAKNESS) {
                        it.totalOccurrences
                    } else {
                        it.mistakePositionCount
                    }
                }.thenByDescending { it.memberPositionCount }
                .thenBy { it.clusterId.toString() }
    }
}

/**
 * One listed cluster, every occurrence of its member positions (newest first), its practisable positions, the newest
 * occurrence of each mistake position (most costly first) and the configuration its evidence was judged under.
 */
internal class RankedCluster(
    val weakness: RecurringWeaknessResponse,
    val occurrences: List<PositionOccurrence>,
    val practisable: Set<UUID>,
    val mistakes: List<PositionOccurrence>,
    val configHash: String,
)

/** The account's clusters in ranking order, with their member positions' analyses by position id. */
internal class RankedWeaknesses(
    val clusters: List<RankedCluster>,
    val analyses: Map<UUID, EngineAnalysis>,
)

private fun EvaluationLossSeverity.isMistake() = this != EvaluationLossSeverity.UNEVALUATED && this >= EvaluationLossSeverity.INACCURACY

/** A mistake position whose depth-16 analysis has a best move and finds an error in a move played there. */
private fun isPractisable(
    check: PositionCheck,
    played: List<PositionOccurrence>,
    analysis: EngineAnalysis?,
): Boolean =
    check.result == PositionCheckResult.MISTAKE &&
        !analysis?.bestMove.isNullOrBlank() &&
        played.any { (clusterLossOf(it.movePlayed, analysis) ?: 0.0) >= EvaluationLossPolicy.THRESHOLD_INACCURACY }

/** The mistake positions of [byPosition] (occurrences newest first), worst loss first, then newest, then id. */
private fun mistakesInOrder(
    byPosition: Map<UUID, List<PositionOccurrence>>,
    checks: Map<UUID, PositionCheck>,
): List<Pair<UUID, List<PositionOccurrence>>> =
    byPosition
        .toList()
        .filter { (id, _) -> checks.getValue(id).result == PositionCheckResult.MISTAKE }
        .sortedWith(
            compareByDescending<Pair<UUID, List<PositionOccurrence>>> { checks.getValue(it.first).worstLoss }
                .thenByDescending {
                    it.second
                        .first()
                        .game.playedAt ?: Instant.MIN
                }.thenBy { it.first.toString() },
        )

private const val NEAR_COPY_PLIES = 4

/**
 * Folds, for presentation, each row into the first kept row sharing a game within [NEAR_COPY_PLIES] plies, adding to
 * that row's `representedPositionCount`.
 */
private fun foldNearCopies(rows: List<ClusterMemberPositionDto>): List<ClusterMemberPositionDto> {
    val represented = mutableListOf<Int>()
    val kept = mutableListOf<ClusterMemberPositionDto>()
    val keptPlies = mutableMapOf<UUID, MutableList<Pair<Int, Int>>>()
    rows.forEach { row ->
        val into =
            row.occurrences
                .flatMap { occurrence ->
                    keptPlies[occurrence.gameId].orEmpty().filter { abs(it.first - occurrence.plyNumber) <= NEAR_COPY_PLIES }
                }.minOfOrNull { it.second }
        if (into == null) {
            row.occurrences.forEach { keptPlies.getOrPut(it.gameId) { mutableListOf() }.add(it.plyNumber to kept.size) }
            kept.add(row)
            represented.add(1)
        } else {
            represented[into]++
        }
    }
    return kept.mapIndexed { index, row -> row.copy(representedPositionCount = represented[index]) }
}

private const val ACCEPTABLE_LOSS = 0.80

/** The evaluated moves losing at most 0.80 pawns; null without an analysis. */
internal fun acceptableMoves(analysis: EngineAnalysis?): List<AcceptableMove>? =
    analysis
        ?.moveEvaluations
        ?.filter { (it.evalLossFromBest ?: Double.MAX_VALUE) <= ACCEPTABLE_LOSS }
        ?.map { AcceptableMove(it.move, it.evalLossFromBest ?: 0.0) }

/** A cluster occurrence's loss in pawns: the stored engine loss of [movePlayed], null when unevaluated. */
internal fun clusterLossOf(
    movePlayed: String,
    analysis: EngineAnalysis?,
): Double? =
    analysis
        ?.moveEvaluations
        ?.firstOrNull { it.move == movePlayed }
        ?.evalLossFromBest
        ?.takeIf { EvaluationLossPolicy.classify(it) != EvaluationLossSeverity.UNEVALUATED }

private fun toWeaknessResponse(
    profile: CommunityWeaknessProfile,
    snapshot: PositionClusterSnapshot,
    representativeFen: String,
    playablePositionCount: Int,
    description: WeaknessDescription?,
): RecurringWeaknessResponse =
    RecurringWeaknessResponse(
        clusterId = profile.clusterId,
        clusterType = snapshot.clusterType,
        classification = profile.classification,
        mistakePositionCount = profile.mistakePositionCount,
        playedWellPositionCount = profile.playedWellPositionCount,
        unevaluatedPositionCount = profile.unevaluatedPositionCount,
        pendingPositionCount = profile.pendingPositionCount,
        mistakeGamesCount = profile.mistakeGamesCount,
        mistakePositionPercentage = profile.mistakePositionPercentage,
        representativeFen = representativeFen,
        memberPositionCount = profile.memberPositionCount,
        totalOccurrences = profile.totalOccurrences,
        distinctGamesCount = profile.distinctGamesCount,
        mistakeCount = profile.mistakeCount,
        rates = profile.rates,
        evaluatedOccurrences = profile.evaluatedOccurrences,
        unevaluatedOccurrences = profile.unevaluatedOccurrences,
        evalLossDistribution = profile.evalLossDistribution.mapKeys { it.key.name },
        evalLossPercentages = profile.evalLossPercentages?.mapKeys { it.key.name },
        meanMistakeLoss = profile.meanMistakeLoss,
        criticality = profile.criticality,
        timeControlDecisionStats = profile.timeControlDecisionStats,
        playablePositionCount = playablePositionCount,
        results = profile.results,
        formatBreakdown = profile.formatBreakdown,
        description = description,
    )

private fun paginatePositions(
    items: List<ClusterMemberPositionDto>,
    page: Int,
    size: Int,
): ClusterMemberPositionsResponse {
    val totalElements = items.size.toLong()
    val totalPages = if (size == 0) 0 else ((totalElements + size - 1) / size).toInt()
    val fromIndex = (page * size).coerceAtMost(items.size)
    val toIndex = ((page + 1) * size).coerceAtMost(items.size)
    val pagedPositions = if (fromIndex < toIndex) items.subList(fromIndex, toIndex) else emptyList()

    return ClusterMemberPositionsResponse(
        page = page,
        size = size,
        totalElements = totalElements,
        totalPages = totalPages,
        hasNext = toIndex < items.size,
        positions = pagedPositions,
    )
}

/** The cluster belongs to a snapshot a rebuild has replaced; mapped to 404 `CLUSTER_SUPERSEDED`. */
class ClusterSupersededException(
    clusterId: UUID,
) : RuntimeException("Cluster $clusterId was replaced by a rebuild")
