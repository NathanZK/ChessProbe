package com.chessprobe.service

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

/**
 * Caps how many engine processes are alive at once and kills the rest on shutdown.
 *
 * A slot is taken before a process starts and given back by the process's own exit notification (`Process.onExit()`),
 * so it is free exactly when the process is gone, whichever path ended it. Slots are handed out in arrival order.
 * Slot holders never wait for another slot, so the limiter cannot deadlock with itself.
 */
internal class EngineProcessLimiter(
    private val maxProcesses: Int,
    private val waitMs: Long,
) {
    init {
        require(maxProcesses >= 1) { "chess.stockfish.max-processes must be >= 1, but was: $maxProcesses" }
    }

    private val slots = Semaphore(maxProcesses, true)
    private val live: MutableSet<Process> = ConcurrentHashMap.newKeySet()

    @Volatile
    private var shuttingDown = false

    /** Processes started and not yet exited. */
    val liveCount: Int get() = live.size

    /**
     * Takes a slot, runs [start] and registers its process.
     *
     * @throws EngineCapacityException when no slot became free within the wait.
     * @throws InterruptedException when interrupted while waiting; the interrupt status is restored first.
     * @throws EngineLaunchRefusedException after [shutdown].
     */
    fun launch(start: () -> Process): Process {
        acquire()
        val process =
            try {
                if (shuttingDown) throw EngineLaunchRefusedException(SHUTTING_DOWN)
                start()
            } catch (e: Throwable) {
                slots.release()
                throw e
            }
        try {
            live.add(process)
            process.onExit().whenComplete { _, _ ->
                live.remove(process)
                slots.release()
            }
        } catch (e: Throwable) {
            // No exit notification will come, so the slot is given back here; the process is killed so it cannot outlive it.
            live.remove(process)
            process.destroyForcibly()
            slots.release()
            throw e
        }
        if (shuttingDown) {
            // Shutdown began after the check above and may have missed this process: kill it here.
            process.destroyForcibly()
            throw EngineLaunchRefusedException(SHUTTING_DOWN)
        }
        return process
    }

    /** Refuses new launches and kills every process still running; their slots free as they exit. */
    fun shutdown() {
        shuttingDown = true
        live.toList().forEach { runCatching { it.destroyForcibly() } }
    }

    private fun acquire() {
        try {
            if (!slots.tryAcquire(waitMs, TimeUnit.MILLISECONDS)) {
                throw EngineCapacityException("All $maxProcesses Stockfish process slots stayed busy for ${waitMs}ms")
            }
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
            throw e
        }
    }

    private companion object {
        const val SHUTTING_DOWN = "Stockfish is shutting down; no new engine process is started"
    }
}
