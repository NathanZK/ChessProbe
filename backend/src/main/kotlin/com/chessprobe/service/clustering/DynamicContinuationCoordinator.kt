package com.chessprobe.service.clustering

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.domain.clustering.TacticalResolutionStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.EngineCapacityException
import com.chessprobe.service.PvContinuationResult
import com.chessprobe.service.QuiescenceOptions
import com.chessprobe.service.ReusableEngine
import com.chessprobe.service.StockfishExecutableResolver
import com.chessprobe.service.StockfishService
import com.chessprobe.service.engineNeverRan
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import com.github.bhlangonijr.chesslib.Board
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.DisposableBean
import org.springframework.beans.factory.annotation.Value
import org.springframework.data.domain.PageRequest
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Service
import org.springframework.transaction.TransactionDefinition
import org.springframework.transaction.support.TransactionTemplate
import java.io.BufferedReader
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * How one preparation depth is searched: the [configHash] its lines and verdicts are stored under, and the
 * [searchBudgetMs] of one search at [depth].
 */
data class PreparationConfig(
    /** Depth (plies) of the nominal line search and of the searches that judge played moves. */
    val depth: Int,
    /** Configuration hash of this depth's lines and verdicts. */
    val configHash: String,
    /** Wall-clock budget, in milliseconds, of one search at [depth]. */
    val searchBudgetMs: Long,
) {
    /** How long a claimed line stays leased: long enough for twice the search budget. */
    val leaseSeconds: Long get() = maxOf(DynamicContinuationCoordinator.LEASE_DURATION_SECONDS, 2 * searchBudgetMs / 1000)
}

/** A position's nominal engine line followed by its forcing (quiescence) continuation; all moves are UCI. */
data class TacticalContinuation(
    /** Depth (plies) the nominal search reached. */
    val achievedDepth: Int,
    /** Nominal PV from the root, converted to UCI. */
    val nominalMoves: List<String>,
    /** Forcing moves replayed after the nominal line; empty when the nominal line ends the game. */
    val continuationMoves: List<String>,
    /** [nominalMoves] followed by [continuationMoves]. */
    val resolvedMoves: List<String>,
    /** Position after [resolvedMoves]. */
    val terminalFen: String,
    /** Why the forcing replay stopped. */
    val terminationReason: TerminationReason,
    /** [terminationReason] mapped to resolved, incomplete or operational failure. */
    val resolutionStatus: TacticalResolutionStatus,
    /** Nominal search's score in centipawns for the side to move at the root; `null` for a mate or without a search. */
    val bestEvalCp: Int? = null,
    /** Nominal search's signed mate distance for the side to move at the root; `null` unless it found a mate. */
    val bestEvalMate: Int? = null,
)

/**
 * The nominal Stockfish search did not reach its target depth. [terminationReason] is `TIMEOUT` when it used its whole
 * time budget and `ENGINE_ERROR` when it ended sooner (engine failed to start, crashed or was interrupted).
 */
class NominalSearchAbortedException(
    /** Why the search ended: `TIMEOUT` or `ENGINE_ERROR`. */
    val terminationReason: TerminationReason,
    message: String,
) : IllegalStateException(message)

/** What [DynamicContinuationCoordinator.resolveForQuery] did. */
sealed interface QueryResolveOutcome {
    /** Another worker holds the row, or saved it since the request began: read it instead. */
    data object Held : QueryResolveOutcome

    /** This call ran the engine; [continuation] is `null` when the engine could not finish the line. */
    data class Ran(
        /** The computed line, also when saving it lost the lease. */
        val continuation: TacticalContinuation?,
    ) : QueryResolveOutcome
}

/**
 * Computes and caches per-position tactical continuations ([PositionContinuationArtifact]) keyed by
 * position and engine/search config hash, for dynamic clustering.
 *
 * Owns a single daemon worker thread that drains a bounded in-memory precompute queue and runs blocking
 * Stockfish searches; at startup, when idle and on a schedule it re-enqueues positions whose artifact is
 * stale-leased or failed (below [MAX_RETRIES]). Concurrent workers coordinate through a DB lease of
 * [PreparationConfig.leaseSeconds] on the artifact row, and each write commits in its own REQUIRES_NEW transaction.
 * The same position can be queued once per depth; the sweep and the verdict pass work only on depths some
 * account has selected. The queue holds at most [queueCapacity] entries; further enqueues are dropped and counted. When a
 * [concurrencyManager] is given, the worker starts its next position only while no interactive engine permit is held,
 * so live similarity searches, game analysis and cluster evaluation go first; a position already started runs to completion.
 * When no line is waiting or recoverable, the same worker has [moveVerdictService] judge the moves played from prepared
 * positions with its one engine process, yielding the same way before each search and returning to lines as soon as
 * one is queued.
 */
@Service
class DynamicContinuationCoordinator(
    private val artifactRepository: PositionContinuationArtifactRepository,
    private val positionRepository: PositionRepository,
    private val stockfishService: StockfishService,
    private val properties: PositionClusteringProperties,
    transactionTemplate: TransactionTemplate,
    @Value("\${chess.stockfish.path:stockfish}")
    private val stockfishPath: String = "stockfish",
    val queueCapacity: Int = 10000,
    @Value("\${chessprobe.continuation.precompute-timeout-ms:$DEFAULT_PRECOMPUTE_TIMEOUT_MS}")
    private val precomputeTimeoutMs: Long = DEFAULT_PRECOMPUTE_TIMEOUT_MS,
    private val concurrencyManager: SimilarityConcurrencyManager? = null,
    private val engineDigestProvider: (() -> String)? = null,
    @Value("\${chess.stockfish.build-id:}")
    private val engineBuildId: String = "",
    private val moveVerdictService: MoveVerdictService? = null,
) : DisposableBean {
    private val logger = LoggerFactory.getLogger(DynamicContinuationCoordinator::class.java)

    init {
        require(precomputeTimeoutMs > 0 && precomputeTimeoutMs * ALLOWANCE_LEASE_FACTOR < LEASE_DURATION_SECONDS * 1000) {
            "chessprobe.continuation.precompute-timeout-ms must be in 1 until ${LEASE_DURATION_SECONDS * 1000 / ALLOWANCE_LEASE_FACTOR}, " +
                "but was: $precomputeTimeoutMs"
        }
    }

    /** Search limits for every precompute, with the configured [precomputeTimeoutMs]. */
    private val precomputeOptions = defaultQuiescenceOptions(precomputeTimeoutMs)

    /**
     * Every repository write gets its own physical transaction (REQUIRES_NEW), even if a caller
     * already holds one: the lease must commit and become visible to other workers on its own, and
     * the Stockfish searches between writes must never extend a transaction this class opened.
     */
    private val writeTransaction =
        TransactionTemplate(
            requireNotNull(transactionTemplate.transactionManager) { "TransactionTemplate has no transaction manager" },
        ).apply { propagationBehavior = TransactionDefinition.PROPAGATION_REQUIRES_NEW }

    private val configs: Map<Int, PreparationConfig> =
        resolveDefaultEngineDigest().let { digest ->
            SUPPORTED_DEPTHS.associateWith { depth ->
                PreparationConfig(
                    depth = depth,
                    configHash =
                        computeConfigHash(engineDigest = digest, nominalDepth = depth, quiescenceTimeoutMs = precomputeTimeoutMs),
                    searchBudgetMs = searchBudgetMs(precomputeTimeoutMs, depth),
                )
            }
        }

    /**
     * Config hash of the default depth, for the default search settings and the engine build (`chess.stockfish.build-id`
     * when set, else the SHA-256 of the resolved binary, or a fallback digest of the path when it cannot be resolved).
     * Computed once at construction.
     */
    val defaultConfigHash: String = configs.getValue(PREPARATION_DEPTH).configHash

    /** The configuration of [depth], which must be one of [SUPPORTED_DEPTHS]. */
    fun config(depth: Int): PreparationConfig = requireNotNull(configs[depth]) { "Unsupported preparation depth: $depth" }

    /** The depths some account has selected, and the default depth. */
    fun selectedDepths(): List<Int> = (positionRepository.findSelectedPreparationDepths() + PREPARATION_DEPTH).distinct()

    private fun resolveDefaultEngineDigest(): String {
        val customDigest = engineDigestProvider?.invoke()
        if (customDigest != null) return customDigest
        if (engineBuildId.isNotBlank()) return "build:$engineBuildId"
        val resolved = StockfishExecutableResolver.resolveExecutableFile(stockfishPath)
        return if (resolved != null) {
            StockfishExecutableResolver.computeFileSha256(resolved)
        } else {
            StockfishExecutableResolver.computeFallbackDigest(stockfishPath)
        }
    }

    /** A position waiting for its line at one depth. */
    private data class Wanted(
        val positionId: UUID,
        val depth: Int,
    )

    private val precomputeQueue = LinkedBlockingQueue<Wanted>(queueCapacity)
    private val queuedPositions = ConcurrentHashMap.newKeySet<Wanted>()
    private val droppedPositionsCount = AtomicLong(0)
    private val recoveredPositionsCount = AtomicLong(0)

    @Volatile
    private var isShuttingDown = false

    /** Positions rejected by [enqueuePositions] because the queue was full, since startup. */
    fun getDroppedPositionsCount(): Long = droppedPositionsCount.get()

    /** Positions re-enqueued by recovery sweeps since startup. */
    fun getRecoveredPositionsCount(): Long = recoveredPositionsCount.get()

    /** Entries waiting in the queue (excludes the one being processed). */
    fun getQueueSize(): Int = precomputeQueue.size

    /** Entries (position and depth) waiting or being processed; used to de-duplicate enqueues. */
    fun getQueuedPositionsCount(): Int = queuedPositions.size

    @Volatile
    private var workerIdle = false

    /** Epoch millis before which no verdict batch starts; 0 while the last one made progress. */
    @Volatile
    private var verdictsNotBefore = 0L

    private val precomputeExecutor: ExecutorService =
        Executors.newSingleThreadExecutor { r ->
            val thread = Thread(r, "dynamic-continuation-precompute")
            thread.isDaemon = true
            thread
        }

    /**
     * The one engine process of the precompute worker, reused across positions (see [ReusableEngine]).
     * Only the worker thread searches with it; it is released whenever the worker has nothing to search or yields to
     * interactive work, so it never holds a process slot or memory while the user is doing something else.
     */
    private val precomputeEngine = ReusableEngine(stockfishService)

    /** Only touched by the worker thread: when the queue was last refilled, and whether a position was processed since. */
    private var lastRefillNanos = System.nanoTime() - TimeUnit.MILLISECONDS.toNanos(MIN_REFILL_INTERVAL_MS)
    private var processedSinceRefill = false

    init {
        precomputeExecutor.submit {
            try {
                recoverEligiblePositions(batchSize = 100)
            } catch (e: Exception) {
                logger.warn("Initial startup recovery sweep encountered an error", e)
            }
            processPrecomputeQueue()
        }
    }

    override fun destroy() {
        isShuttingDown = true
        precomputeExecutor.shutdown()
        // Wake an idle worker at once; a running computation gets the grace period, since an aborted one burns a retry.
        if (workerIdle) precomputeExecutor.shutdownNow()
        try {
            if (!precomputeExecutor.awaitTermination(2, TimeUnit.SECONDS)) {
                precomputeExecutor.shutdownNow()
            }
        } catch (e: InterruptedException) {
            logger.info("Interrupted during executor termination, forcing shutdown", e)
            precomputeExecutor.shutdownNow()
            Thread.currentThread().interrupt()
        } finally {
            precomputeEngine.close()
        }
    }

    /**
     * Queues positions for background continuation precompute at [depth]; returns without waiting.
     *
     * Ids already queued or in progress at that depth are skipped. When the queue is full the id is dropped, counted in
     * [getDroppedPositionsCount] (one warning per call, not per id) and left for a later recovery sweep, which only
     * finds positions that already have an artifact row. No-op once shutdown has started.
     */
    fun enqueuePositions(
        positionIds: Collection<UUID>,
        depth: Int = PREPARATION_DEPTH,
    ) {
        if (isShuttingDown) return
        var dropped = 0L
        for (id in positionIds) {
            val wanted = Wanted(id, depth)
            if (queuedPositions.add(wanted) && !precomputeQueue.offer(wanted)) {
                queuedPositions.remove(wanted)
                dropped++
            }
        }
        if (dropped > 0) {
            droppedPositionsCount.addAndGet(dropped)
            logger.warn("Precompute queue full (capacity={}), dropped {} position(s) for the recovery sweep", queueCapacity, dropped)
        }
    }

    /**
     * For each selected depth, enqueues up to [batchSize] positions (oldest first) whose line at that depth is
     * unfinished: FAILED or PENDING with an expired lease, and under [MAX_RETRIES]. A position played only by accounts
     * on other depths is left alone. Returns how many were newly queued.
     *
     * Stops early when the queue is full. A failing lookup is swallowed and yields 0; returns 0 during shutdown.
     */
    fun recoverEligiblePositions(batchSize: Int = 100): Int {
        if (isShuttingDown) return 0
        val depths = runCatching { selectedDepths() }.getOrDefault(listOf(PREPARATION_DEPTH))
        return depths.sumOf { recoverAtDepth(config(it), batchSize) }
    }

    private fun recoverAtDepth(
        config: PreparationConfig,
        batchSize: Int,
    ): Int {
        val pageable = PageRequest.of(0, batchSize)
        val now = Instant.now()
        val eligible =
            runCatching {
                positionRepository.findEligiblePositionsForContinuation(
                    configHash = config.configHash,
                    depth = config.depth,
                    now = now,
                    maxRetries = MAX_RETRIES,
                    pageable = pageable,
                )
            }.getOrNull() ?: emptyList()
        if (eligible.isEmpty()) return 0

        var count = 0
        for (pos in eligible) {
            if (isShuttingDown) break
            val wanted = Wanted(pos.id, config.depth)
            if (queuedPositions.add(wanted)) {
                if (precomputeQueue.offer(wanted)) {
                    count++
                } else {
                    queuedPositions.remove(wanted)
                    break
                }
            }
        }
        if (count > 0) {
            recoveredPositionsCount.addAndGet(count.toLong())
            logger.info("Recovered {} eligible positions into precompute queue for depth {}", count, config.depth)
        }
        return count
    }

    /**
     * Runs [recoverEligiblePositions] every `chessprobe.continuation.recovery.interval-ms` (default 30 s);
     * errors are logged, never thrown.
     */
    @Scheduled(
        fixedDelayString = "\${chessprobe.continuation.recovery.interval-ms:30000}",
        initialDelayString = "\${chessprobe.continuation.recovery.initial-delay-ms:10000}",
    )
    fun scheduledRecoverySweep() {
        try {
            recoverEligiblePositions(batchSize = 100)
        } catch (e: Exception) {
            logger.error("Error during scheduled continuation recovery sweep", e)
        }
    }

    private fun processPrecomputeQueue() {
        while (!Thread.currentThread().isInterrupted && !isShuttingDown) {
            try {
                processSingleQueueItem()
            } catch (e: InterruptedException) {
                logger.info("Precompute worker interrupted, shutting down", e)
                Thread.currentThread().interrupt()
                break
            } catch (e: Exception) {
                logger.error("Error processing precompute queue item", e)
            }
        }
    }

    /** Blocks while there is no engine file, saying so once instead of failing position after position. */
    private fun awaitEngine() {
        if (!stockfishService.isEngineMissing()) return
        logger.warn("The chess engine {} is missing; background preparation waits for it", stockfishPath)
        workerIdle = true
        try {
            while (stockfishService.isEngineMissing() && !isShuttingDown) Thread.sleep(ENGINE_RECHECK_MS)
        } finally {
            workerIdle = false
        }
    }

    private fun processSingleQueueItem() {
        var wanted = precomputeQueue.poll() ?: refillAfterProgress()
        if (wanted == null && !verdictsDue()) {
            precomputeEngine.discard() // nothing to search: give the process slot back
            wanted = pollIdle(IDLE_POLL_MS)
        }
        if (wanted != null) {
            processedSinceRefill = true
            try {
                awaitIdleEngine()
                // Its accounts may have switched depth while it waited.
                val dropped = isShuttingDown || positionRepository.isWantedOnlyAtOtherDepths(wanted.positionId, wanted.depth)
                val position = if (dropped) null else positionRepository.findById(wanted.positionId).orElse(null)
                if (position != null) {
                    getOrComputeContinuation(position, wanted.depth, precomputeEngine)
                }
            } finally {
                queuedPositions.remove(wanted)
                // A new line may bring moves to judge.
                verdictsNotBefore = 0L
            }
        } else if (recoverEligiblePositions(batchSize = 100) == 0 && precomputeQueue.isEmpty()) {
            judgePlayedMoves()
        }
    }

    private fun verdictsDue(): Boolean = moveVerdictService != null && System.currentTimeMillis() >= verdictsNotBefore

    private fun judgePlayedMoves() {
        val verdicts = moveVerdictService ?: return
        if (!verdictsDue()) return
        // Set first: a pass that throws must not be retried on every loop.
        verdictsNotBefore = System.currentTimeMillis() + VERDICT_RECHECK_MS
        val written =
            selectedDepths().map(::config).sumOf { config ->
                verdicts.judgeBatch(config.configHash, config.depth, config.searchBudgetMs, precomputeEngine) {
                    awaitIdleEngine()
                    !isShuttingDown && precomputeQueue.isEmpty()
                }
            }
        // Nothing left, or the engine would not start: look again later, not on every poll.
        if (written > 0) verdictsNotBefore = 0L
    }

    /**
     * Refills a queue the worker has just drained, without the idle wait: with the engine kept running a batch of 100 takes about
     * a second, so waiting 2 s per batch would cap the throughput. Only after progress (an idle backend queries as before), and
     * at most once per [MIN_REFILL_INTERVAL_MS] (positions that fail at once without counting a retry stay eligible and must not
     * be queried in a tight loop): the rest of that interval is waited out on the queue. Null when there was no progress or
     * nothing is eligible.
     */
    private fun refillAfterProgress(): Wanted? {
        if (!processedSinceRefill) return null
        val remainingMs = MIN_REFILL_INTERVAL_MS - TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - lastRefillNanos)
        val arrived = if (remainingMs > 0) pollIdle(remainingMs) else null
        if (arrived != null) return arrived
        processedSinceRefill = false
        lastRefillNanos = System.nanoTime()
        return if (recoverEligiblePositions(batchSize = 100) > 0) precomputeQueue.poll() else null
    }

    /** Waits up to [millis] for a queued position; counts as idle for [destroy], whose interrupt ends the wait. */
    private fun pollIdle(millis: Long): Wanted? {
        workerIdle = true
        try {
            return precomputeQueue.poll(millis, TimeUnit.MILLISECONDS)
        } finally {
            workerIdle = false
        }
    }

    /**
     * Blocks while an engine permit is held elsewhere (see [SimilarityConcurrencyManager.isIdle]) or until shutdown.
     * Counts as idle for [destroy], whose interrupt ends the wait with an [InterruptedException].
     */
    private fun awaitIdleEngine() {
        awaitEngine()
        val gate = concurrencyManager ?: return
        if (gate.isIdle()) return
        precomputeEngine.discard() // interactive work needs the process slots
        workerIdle = true
        try {
            while (!gate.isIdle() && !isShuttingDown) Thread.sleep(YIELD_POLL_MS)
        } finally {
            workerIdle = false
        }
    }

    /**
     * Plays [nominalMoves] (UCI or SAN, see `resolveLegalMove`) from [rootFen], then resolves the forcing
     * continuation from the resulting position with a bounded Stockfish search.
     *
     * If the nominal line ends in mate, stalemate or a draw no engine search runs and the result is
     * RESOLVED_TERMINAL. Engine timeouts and errors do not throw; they surface as OPERATIONAL_FAILURE. A busy engine
     * ([EngineCapacityException]) or a refused launch is not an engine result and throws. When
     * [quiescenceReader] is given, no subprocess is started and commands go to [quiescenceSendCommand]
     * (test seam). Blocks on the engine.
     *
     * @throws IllegalArgumentException if a nominal move is illegal or ambiguous in its position.
     */
    fun resolveTacticalContinuation(
        rootFen: String,
        nominalMoves: List<String>,
        achievedDepth: Int,
        quiescenceOptions: QuiescenceOptions = precomputeOptions,
        quiescenceReader: BufferedReader? = null,
        quiescenceSendCommand: (String) -> Unit = {},
        engine: ReusableEngine? = null,
    ): TacticalContinuation {
        val board = Board()
        board.loadFromFen(rootFen)
        val uciNominalMoves =
            nominalMoves.map { notation ->
                val move = resolveLegalMove(board, notation)
                board.doMove(move)
                move.toString()
            }
        val postNominalFen = board.fen

        if (board.isMated || board.isDraw || board.isStaleMate) {
            return TacticalContinuation(
                achievedDepth = achievedDepth,
                nominalMoves = uciNominalMoves,
                continuationMoves = emptyList(),
                resolvedMoves = uciNominalMoves,
                terminalFen = postNominalFen,
                terminationReason = TerminationReason.TERMINAL,
                resolutionStatus = TacticalResolutionStatus.RESOLVED_TERMINAL,
            )
        }

        val qResult = executeQuiescence(postNominalFen, quiescenceOptions, quiescenceReader, quiescenceSendCommand, engine)
        val resolutionStatus = mapTerminationReason(qResult.terminationReason)

        return TacticalContinuation(
            achievedDepth = achievedDepth,
            nominalMoves = uciNominalMoves,
            continuationMoves = qResult.moves,
            resolvedMoves = uciNominalMoves + qResult.moves,
            terminalFen = qResult.terminalFen,
            terminationReason = qResult.terminationReason,
            resolutionStatus = resolutionStatus,
        )
    }

    private fun executeQuiescence(
        fen: String,
        options: QuiescenceOptions,
        reader: BufferedReader?,
        sendCommand: (String) -> Unit,
        engine: ReusableEngine? = null,
    ): PvContinuationResult =
        if (reader != null) {
            stockfishService.resolveForcingPvContinuation(
                fen = fen,
                options = options,
                reader = reader,
                sendCommand = sendCommand,
            )
        } else {
            stockfishService.resolveForcingPvContinuation(
                fen = fen,
                options = options,
                engine = engine,
            )
        }

    private fun mapTerminationReason(reason: TerminationReason): TacticalResolutionStatus =
        when (reason) {
            TerminationReason.QUIET_STOP -> TacticalResolutionStatus.RESOLVED_QUIET
            TerminationReason.TERMINAL -> TacticalResolutionStatus.RESOLVED_TERMINAL
            TerminationReason.PV_EXHAUSTED,
            TerminationReason.PLY_LIMIT,
            TerminationReason.NODE_LIMIT,
            -> TacticalResolutionStatus.INCOMPLETE_LIMIT
            TerminationReason.TIMEOUT,
            TerminationReason.ENGINE_ERROR,
            -> TacticalResolutionStatus.OPERATIONAL_FAILURE
        }

    /**
     * Runs a single-line nominal Stockfish search on [rootFen] to [targetDepth] (see [searchBudgetMs] for its time
     * budget), then resolves its forcing continuation. Blocks on the engine.
     *
     * @throws NominalSearchAbortedException (an [IllegalStateException]) if the nominal search does not reach
     * [targetDepth], including on engine failure or timeout.
     * @throws EngineCapacityException when no engine process slot was free in time.
     */
    fun resolveTacticalContinuation(
        rootFen: String,
        targetDepth: Int = PREPARATION_DEPTH,
        quiescenceOptions: QuiescenceOptions = precomputeOptions,
        engine: ReusableEngine? = null,
    ): TacticalContinuation {
        val budgetMs = searchBudgetMs(quiescenceOptions.timeoutMs, targetDepth)
        val startedNanos = System.nanoTime()
        val nominal = stockfishService.analyzeFullPv(rootFen, targetDepth, budgetMs, engine = engine)
        if (nominal.achievedDepth < targetDepth) {
            val usedBudget = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedNanos) >= budgetMs
            throw NominalSearchAbortedException(
                if (usedBudget) TerminationReason.TIMEOUT else TerminationReason.ENGINE_ERROR,
                "Nominal search aborted: achievedDepth=${nominal.achievedDepth} < targetDepth=$targetDepth (budget ${budgetMs}ms)",
            )
        }
        return resolveTacticalContinuation(
            rootFen = rootFen,
            nominalMoves = nominal.moves,
            achievedDepth = nominal.achievedDepth,
            quiescenceOptions = quiescenceOptions,
            engine = engine,
        ).copy(bestEvalCp = nominal.evalCentipawns, bestEvalMate = nominal.mateDepth)
    }

    /**
     * Not `@Transactional`: the Stockfish searches below run for seconds and must not hold a
     * database connection. Each repository write runs in its own short [writeTransaction]
     * transaction, which also works when the background worker self-invokes this method
     * (self-invocation bypasses Spring's `@Transactional` proxy).
     */
    fun getOrComputeContinuation(
        position: Position,
        depth: Int = PREPARATION_DEPTH,
        engine: ReusableEngine? = null,
    ): PositionContinuationArtifact {
        val config = config(depth)
        val configHash = config.configHash
        val existing = artifactRepository.findByPositionIdAndConfigHash(position.id, configHash)
        if (existing != null && existing.status == PositionContinuationStatus.COMPLETED) {
            return existing
        }

        val artifactId = existing?.id ?: UUID.randomUUID()
        val leaseToken = UUID.randomUUID().toString()
        val now = Instant.now()
        val leaseExpiresAt = now.plusSeconds(config.leaseSeconds)

        val claimed =
            inTransaction {
                claimOrReclaim(existing, artifactId, position.id, configHash, leaseToken, leaseExpiresAt, now)
            }
        if (!claimed) {
            return artifactRepository.findByPositionIdAndConfigHash(position.id, configHash)
                ?: PositionContinuationArtifact(
                    id = artifactId,
                    positionId = position.id,
                    configHash = configHash,
                    status = PositionContinuationStatus.PENDING,
                )
        }

        val targetId = artifactRepository.findByPositionIdAndConfigHash(position.id, configHash)?.id ?: artifactId
        return executeAndPersistContinuation(position, targetId, leaseToken, config, engine)
    }

    /**
     * Computes the continuation of [position] for a search that cannot use what is stored, under the row's lease, and
     * saves it. Unlike the background path it also takes a finished but unresolved row and one out of retries (see
     * `claimForQuery`). [requestedAt] is when the search began. Not `@Transactional`; blocks on the engine.
     */
    fun resolveForQuery(
        position: Position,
        requestedAt: Instant,
        depth: Int = PREPARATION_DEPTH,
    ): QueryResolveOutcome {
        val config = config(depth)
        val configHash = config.configHash
        val leaseToken = UUID.randomUUID().toString()
        val now = Instant.now()
        val leaseExpiresAt = now.plusSeconds(config.leaseSeconds)
        val claimed =
            inTransaction {
                artifactRepository.insertPendingIfAbsent(
                    id = UUID.randomUUID(),
                    positionId = position.id,
                    configHash = configHash,
                    leaseToken = leaseToken,
                    leaseExpiresAt = leaseExpiresAt,
                    now = now,
                ) > 0 ||
                    artifactRepository.claimForQuery(position.id, configHash, leaseToken, leaseExpiresAt, requestedAt, now) > 0
            }
        if (!claimed) return QueryResolveOutcome.Held

        val row = requireNotNull(artifactRepository.findState(position.id, configHash)) { "Claimed artifact is missing" }
        val continuation =
            try {
                resolveTacticalContinuation(rootFen = position.fen, targetDepth = depth, quiescenceOptions = precomputeOptions)
            } catch (e: Exception) {
                if (e.engineNeverRan()) {
                    inTransaction { artifactRepository.releaseLease(row.id, leaseToken, Instant.now()) }
                    throw e
                }
                logger.warn("Failed to compute the query continuation for position {}", position.id, e)
                null
            }
        val usable = continuation?.takeIf { it.resolutionStatus != TacticalResolutionStatus.OPERATIONAL_FAILURE }
        inTransaction {
            when {
                usable != null -> complete(row.id, leaseToken, PositionContinuationStatus.COMPLETED, usable)
                // A finished row is never downgraded by a failed search.
                row.status == PositionContinuationStatus.COMPLETED -> artifactRepository.releaseLease(row.id, leaseToken, Instant.now())
                else ->
                    artifactRepository.failLeasedArtifact(
                        id = row.id,
                        leaseToken = leaseToken,
                        status = PositionContinuationStatus.FAILED,
                        resolutionStatus = TacticalResolutionStatus.OPERATIONAL_FAILURE,
                        terminationReason = continuation?.terminationReason,
                        errorMessage = "Query-time resolution failed",
                        now = Instant.now(),
                    )
            }
        }
        return QueryResolveOutcome.Ran(usable)
    }

    private fun complete(
        id: UUID,
        leaseToken: String,
        status: PositionContinuationStatus,
        continuation: TacticalContinuation,
    ): Int =
        artifactRepository.completeLeasedArtifact(
            id = id,
            leaseToken = leaseToken,
            status = status,
            resolutionStatus = continuation.resolutionStatus,
            achievedDepth = continuation.achievedDepth,
            nominalMoves = continuation.nominalMoves.joinToString(" "),
            continuationMoves = continuation.continuationMoves.joinToString(" "),
            resolvedMoves = continuation.resolvedMoves.joinToString(" "),
            terminalFen = continuation.terminalFen,
            terminationReason = continuation.terminationReason,
            now = Instant.now(),
            bestEvalCp = continuation.bestEvalCp,
            bestEvalMate = continuation.bestEvalMate,
        )

    private fun claimOrReclaim(
        existing: PositionContinuationArtifact?,
        artifactId: UUID,
        positionId: UUID,
        configHash: String,
        leaseToken: String,
        leaseExpiresAt: Instant,
        now: Instant,
    ): Boolean =
        if (existing == null) {
            artifactRepository.insertPendingIfAbsent(
                id = artifactId,
                positionId = positionId,
                configHash = configHash,
                leaseToken = leaseToken,
                leaseExpiresAt = leaseExpiresAt,
                now = now,
            ) > 0
        } else {
            artifactRepository.reclaimStaleOrFailed(
                positionId = positionId,
                configHash = configHash,
                leaseToken = leaseToken,
                leaseExpiresAt = leaseExpiresAt,
                maxRetries = MAX_RETRIES,
                now = now,
            ) > 0
        }

    private fun executeAndPersistContinuation(
        position: Position,
        targetId: UUID,
        leaseToken: String,
        config: PreparationConfig,
        engine: ReusableEngine? = null,
    ): PositionContinuationArtifact =
        try {
            val continuation =
                resolveTacticalContinuation(
                    rootFen = position.fen,
                    targetDepth = config.depth,
                    quiescenceOptions = precomputeOptions,
                    engine = engine,
                )

            val status =
                if (continuation.resolutionStatus == TacticalResolutionStatus.OPERATIONAL_FAILURE) {
                    logger.warn("Continuation for position {} failed: {}", position.id, continuation.terminationReason)
                    PositionContinuationStatus.FAILED
                } else {
                    PositionContinuationStatus.COMPLETED
                }

            inTransaction { complete(targetId, leaseToken, status, continuation) }
            artifactRepository.findByPositionIdAndConfigHash(position.id, config.configHash)
                ?: error("Artifact missing after completeLeasedArtifact")
        } catch (e: Exception) {
            val unrun = e.engineNeverRan()
            if (unrun) {
                // No engine ran (busy, refused or interrupted): give the lease back so the row is picked up again later.
                // It is not marked FAILED, though a row reclaimed from FAILED keeps the retry that reclaim already counted.
                logger.info("No engine run for position {}; the row keeps no failure", position.id, e)
            } else {
                logger.warn("Failed to compute dynamic continuation for position {}", position.id, e)
            }
            inTransaction {
                if (unrun) {
                    artifactRepository.releaseLease(targetId, leaseToken, Instant.now())
                } else {
                    artifactRepository.failLeasedArtifact(
                        id = targetId,
                        leaseToken = leaseToken,
                        status = PositionContinuationStatus.FAILED,
                        resolutionStatus = TacticalResolutionStatus.OPERATIONAL_FAILURE,
                        terminationReason = (e as? NominalSearchAbortedException)?.terminationReason,
                        errorMessage = e.message?.take(500),
                        now = Instant.now(),
                    )
                }
            }
            artifactRepository.findByPositionIdAndConfigHash(position.id, config.configHash)
                ?: error("Artifact missing after the lease was released or failed")
        }

    private fun <T> inTransaction(block: () -> T): T = writeTransaction.execute { block() } ?: error("Transaction callback returned null")

    /**
     * Returns an artifact for every position: COMPLETED ones from the cache, the rest computed synchronously
     * one at a time via [getOrComputeContinuation] (blocking engine work and DB writes).
     *
     * Entries for computed positions may be PENDING (another worker holds the lease) or FAILED. A seeded PENDING
     * row without a lease is claimed and computed here like any other missing one.
     */
    fun evaluateBatch(
        positions: List<Position>,
        depth: Int = PREPARATION_DEPTH,
    ): Map<UUID, PositionContinuationArtifact> {
        val configHash = config(depth).configHash
        if (positions.isEmpty()) return emptyMap()

        val positionIds = positions.map { it.id }.toSet()
        val cached =
            artifactRepository
                .findByPositionIdInAndConfigHash(positionIds, configHash)
                .filter { it.status == PositionContinuationStatus.COMPLETED }
                .associateBy { it.positionId }

        val resultMap = cached.toMutableMap()
        val remaining = positions.filter { !cached.containsKey(it.id) }

        for (pos in remaining) {
            val artifact = getOrComputeContinuation(pos, depth)
            resultMap[pos.id] = artifact
        }

        return resultMap
    }

    /**
     * Lease and retry limits for continuation artifacts, and the configuration-hash inputs that decide when a stored
     * artifact is still reusable.
     */
    companion object {
        /** How long a claimed artifact stays leased before another worker may reclaim it. */
        const val LEASE_DURATION_SECONDS = 60L

        /** Reclaims allowed per artifact; after this many, a stale or failed artifact is no longer retried. */
        const val MAX_RETRIES = 3

        /** Shortest pause between two immediate refills of a drained queue (see [refillAfterProgress]). */
        const val MIN_REFILL_INTERVAL_MS = 1_000L

        /** The default preparation depth: depth of the nominal line search and of the searches that judge played moves. */
        const val PREPARATION_DEPTH = 10

        /** The depths an account may choose for preparation. */
        val SUPPORTED_DEPTHS = listOf(10, 12, 14, 16, 18, 20)

        private const val YIELD_POLL_MS = 250L
        private const val ENGINE_RECHECK_MS = 10_000L
        private const val IDLE_POLL_MS = 2_000L
        private const val VERDICT_RECHECK_MS = 30_000L

        /** The nominal search's time budget, in quiescence allowances. */
        private const val NOMINAL_BUDGET_FACTOR = 4

        /**
         * Default wall-clock allowance, in milliseconds, for one precompute quiescence search (the nominal search gets
         * four times it). Generous on purpose: a slow host spends most of it starting the engine, and a search that
         * finishes early costs nothing extra. Overridden by `chessprobe.continuation.precompute-timeout-ms`.
         */
        const val DEFAULT_PRECOMPUTE_TIMEOUT_MS = 5000L

        /** One nominal search (4x) plus one quiescence search (1x) must fit in a single lease, with one more allowance for engine start-up. */
        private const val ALLOWANCE_LEASE_FACTOR = 6

        /**
         * Budget of one search at [depth]: [NOMINAL_BUDGET_FACTOR] times [allowanceMs] at the default depth, and as
         * much again for every two plies beyond it.
         */
        fun searchBudgetMs(
            allowanceMs: Long,
            depth: Int,
        ): Long = allowanceMs * NOMINAL_BUDGET_FACTOR * (2 + maxOf(depth - PREPARATION_DEPTH, 0)) / 2

        /** Quiescence limits used for precompute with [timeoutMs] as the allowance; the rest matches [computeConfigHash]. */
        fun defaultQuiescenceOptions(timeoutMs: Long = DEFAULT_PRECOMPUTE_TIMEOUT_MS): QuiescenceOptions =
            QuiescenceOptions(
                maxDepth = 8,
                maxNodes = 5000L,
                timeoutMs = timeoutMs,
                maxPlies = 10,
            )

        /**
         * Hex SHA-256 over every input that changes a continuation result (engine binary digest, UCI options,
         * search limits, canonicalisation and feature versions). Changing any input yields a new hash, so
         * artifacts computed under old settings are ignored rather than reused.
         */
        fun computeConfigHash(
            engineDigest: String = StockfishService.computeFallbackDigest("stockfish"),
            threads: Int = StockfishService.UCI_THREADS,
            hashMb: Int = StockfishService.UCI_HASH_MB,
            ponder: Boolean = StockfishService.UCI_PONDER,
            nominalDepth: Int = PREPARATION_DEPTH,
            multiPv: Int = 1,
            quiescenceDepth: Int = 8,
            quiescenceNodes: Long = 5000L,
            quiescenceTimeoutMs: Long = DEFAULT_PRECOMPUTE_TIMEOUT_MS,
            quiescenceMaxPlies: Int = 10,
            canonicalizationVersion: String = "fen-v1",
            featureVersion: String = "tactical-v1",
        ): String {
            val raw =
                "stockfish|bin:$engineDigest|threads:$threads|hash:$hashMb|ponder:$ponder|" +
                    "d:$nominalDepth|mpv:$multiPv|qd:$quiescenceDepth|" +
                    "qn:$quiescenceNodes|qt:$quiescenceTimeoutMs|qp:$quiescenceMaxPlies|" +
                    "canon:$canonicalizationVersion|feat:$featureVersion"
            val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray())
            return digest.joinToString("") { "%02x".format(it) }
        }
    }
}
