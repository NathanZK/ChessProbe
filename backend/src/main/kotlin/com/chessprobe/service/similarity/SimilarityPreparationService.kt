package com.chessprobe.service.similarity

import com.chessprobe.domain.clustering.PositionMoveVerdict
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.repository.clustering.PositionMoveVerdictRepository
import com.chessprobe.service.clustering.DynamicContinuationCoordinator
import org.slf4j.LoggerFactory
import org.springframework.boot.context.event.ApplicationReadyEvent
import org.springframework.context.event.EventListener
import org.springframework.stereotype.Service
import org.springframework.transaction.support.TransactionTemplate
import java.time.Instant
import java.util.UUID

/** Where the background preparation of an account's stored continuations stands. */
enum class PreparationState {
    /** The account has positions and none has a stored-continuation row yet. */
    NOT_STARTED,

    /** Some position is still waiting for, or being given, its continuation (or has retries left after a failure). */
    RUNNING,

    /** Every position has a completed continuation; also the state of an account with no positions. */
    READY,

    /** Every position is either prepared or out of retries after failing (for example on a timeout); at least one failed. */
    PARTLY_FAILED,
}

/**
 * Preparation progress for one account under its depth's configuration hash. [preparedPositions] counts only positions
 * with a COMPLETED continuation (pending and failed ones are not prepared); [totalPositions] is the account's distinct
 * positions, so `preparedPositions <= totalPositions`. [state] and [preparedPositions] describe the engine lines only;
 * the moves played are judged afterwards and counted in [checkedPositions].
 */
data class PreparationProgress(
    /** Where preparation stands; see [PreparationState]. */
    val state: PreparationState,
    /** Positions with a COMPLETED continuation, whatever its resolution status. */
    val preparedPositions: Int,
    /** The account's distinct positions; 0 for an account with no games. */
    val totalPositions: Int,
    /** Positions whose every move played by the account has a final verdict. */
    val checkedPositions: Int = 0,
    /** Search depth of the lines and verdicts. */
    val depth: Int = DynamicContinuationCoordinator.PREPARATION_DEPTH,
) {
    /** True when more preparation will not change the corpus: [PreparationState.READY] or [PreparationState.PARTLY_FAILED]. */
    val isSettled: Boolean get() = state == PreparationState.READY || state == PreparationState.PARTLY_FAILED
}

/**
 * Prepares an account's stored dynamic continuations in the background after an import, and reports how far that has
 * got. Reuses [DynamicContinuationCoordinator] for the queue, the recovery sweep, leases and retries; adds no queue.
 */
@Service
class SimilarityPreparationService(
    private val artifactRepository: PositionContinuationArtifactRepository,
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val coordinator: DynamicContinuationCoordinator,
    private val transactionTemplate: TransactionTemplate,
    private val verdictRepository: PositionMoveVerdictRepository,
    private val accountRepository: ChessAccountRepository,
    private val dynamicCache: DynamicSimilarityCache,
) {
    private val logger = LoggerFactory.getLogger(SimilarityPreparationService::class.java)

    /**
     * Once the application is ready, [prepare]s every account with a position that has no row under its depth's
     * configuration, as after an engine or timeout change. Failures are logged, never thrown.
     */
    @EventListener(ApplicationReadyEvent::class)
    fun prepareUnpreparedAccounts() {
        runCatching {
            coordinator.selectedDepths().flatMap {
                artifactRepository.findAccountIdsWithUnpreparedPositions(coordinator.config(it).configHash, it)
            }
        }.onFailure { logger.warn("Could not look for accounts to prepare again", it) }
            .getOrDefault(emptyList())
            .forEach { accountId ->
                runCatching { prepare(accountId) }.onFailure { logger.warn("Could not prepare account {}", accountId, it) }
            }
    }

    /**
     * Gives every position of account [accountId] that has no continuation row at the account's depth a
     * leaseless PENDING row, then queues the account's PENDING positions. Returns without waiting for any engine work.
     *
     * Idempotent and safe to run concurrently: existing rows are never changed, so a position that is COMPLETED,
     * FAILED or out of retries is neither reset nor queued (the recovery sweep retries FAILED ones up to the retry
     * limit). Ids dropped from a full queue keep their row and are picked up by the sweep. Needs PostgreSQL.
     */
    fun prepare(accountId: UUID) {
        val config = configOf(accountId)
        val hash = config.configHash
        transactionTemplate.executeWithoutResult { artifactRepository.seedPendingForAccount(accountId, hash, Instant.now()) }
        val pending = artifactRepository.findPendingPositionIdsForAccount(accountId, hash)
        if (pending.isNotEmpty()) coordinator.enqueuePositions(pending, config.depth)
    }

    /**
     * Makes [depth] the preparation depth of account [accountId], drops its cached similarity index and [prepare]s it.
     * Rows of other depths are kept, so returning to one finds its work done. Idempotent.
     *
     * @throws IllegalArgumentException if [depth] is not one of [DynamicContinuationCoordinator.SUPPORTED_DEPTHS].
     */
    fun changeDepth(
        accountId: UUID,
        depth: Int,
    ) {
        require(depth in DynamicContinuationCoordinator.SUPPORTED_DEPTHS) {
            "Preparation depth must be one of ${DynamicContinuationCoordinator.SUPPORTED_DEPTHS.joinToString()}"
        }
        transactionTemplate.executeWithoutResult { accountRepository.updatePreparationDepth(accountId, depth) }
        dynamicCache.invalidate(accountId)
        prepare(accountId)
    }

    private fun configOf(accountId: UUID) =
        coordinator.config(accountRepository.findPreparationDepth(accountId) ?: DynamicContinuationCoordinator.PREPARATION_DEPTH)

    /**
     * Preparation progress of account [accountId] at its preparation depth; read-only.
     *
     * No positions means READY (0 of 0). Otherwise READY when all are prepared, PARTLY_FAILED when every position is
     * prepared or has failed for good, NOT_STARTED when none has a row, and RUNNING for anything else.
     */
    fun progress(accountId: UUID): PreparationProgress {
        val config = configOf(accountId)
        val total = occurrenceRepository.countDistinctPositionsByChessAccountId(accountId)
        val counts =
            artifactRepository.countPreparation(
                accountId = accountId,
                configHash = config.configHash,
                maxRetries = DynamicContinuationCoordinator.MAX_RETRIES,
                now = Instant.now(),
            )
        val state =
            when {
                counts.prepared >= total -> PreparationState.READY
                counts.prepared + counts.failedFinal >= total -> PreparationState.PARTLY_FAILED
                counts.withRow == 0L -> PreparationState.NOT_STARTED
                else -> PreparationState.RUNNING
            }
        val checked = total - verdictRepository.countUncheckedPositions(accountId, config.configHash, PositionMoveVerdict.MAX_ATTEMPTS)
        return PreparationProgress(state, counts.prepared.toInt(), total.toInt(), checked.toInt(), config.depth)
    }
}
