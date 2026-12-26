package com.chessprobe.service.similarity

import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Component
import java.util.concurrent.Semaphore
import java.util.concurrent.atomic.AtomicInteger

/**
 * Caps how much engine-heavy work runs at once, without queueing: one shared permit pool gates dynamic
 * position-similarity sessions (including query-time continuation resolution), each position of an account or
 * game analysis job, and per-cluster evaluation in recurring weakness discovery (analysis jobs and discovery retry
 * when no permit is free). Background precompute of stored continuations never holds a permit; it only waits for
 * [isIdle] before starting its next search. Permits taken as background (account analysis) use capacity like any
 * other but do not make the pool busy for precompute. Move evaluation and continuation take no permit.
 *
 * This is work admission only. How many Stockfish processes exist is limited separately, at the launch point, by
 * `StockfishService` (`chess.stockfish.max-processes`); a permit is not a process.
 *
 * @param maxConcurrentSessions permit count from `chess.similarity.dynamic.max-concurrent-sessions`
 *   (default 2); must be >= 1 or bean creation fails with [IllegalArgumentException].
 */
@Component
class SimilarityConcurrencyManager(
    @Value("\${chess.similarity.dynamic.max-concurrent-sessions:2}")
    private val maxConcurrentSessions: Int = 2,
) {
    /** How many permits the pool has. */
    val size: Int get() = maxConcurrentSessions

    init {
        require(maxConcurrentSessions >= 1) {
            "chess.similarity.dynamic.max-concurrent-sessions must be >= 1, but was: $maxConcurrentSessions"
        }
    }

    private val semaphore = Semaphore(maxConcurrentSessions)

    private val backgroundHeld = AtomicInteger()

    /** True when every held permit is a background one, i.e. nothing a user is waiting for is running now. */
    fun isIdle(): Boolean = maxConcurrentSessions - semaphore.availablePermits() <= backgroundHeld.get()

    /** True when at least one permit is free now. */
    fun hasFreePermit(): Boolean = semaphore.availablePermits() > 0

    /**
     * Runs [onPermitAcquired] if a permit is free right now, otherwise runs [onCapacityExceeded] immediately
     * on the calling thread instead of waiting.
     *
     * The permit is released when [onPermitAcquired] returns or throws; exceptions from either block
     * propagate. A [background] permit does not count against [isIdle].
     */
    fun <T> withPermitOrFallback(
        onPermitAcquired: () -> T,
        onCapacityExceeded: () -> T,
        background: Boolean = false,
    ): T {
        if (!semaphore.tryAcquire()) {
            return onCapacityExceeded()
        }
        if (background) backgroundHeld.incrementAndGet()
        return try {
            onPermitAcquired()
        } finally {
            if (background) backgroundHeld.decrementAndGet()
            semaphore.release()
        }
    }
}
