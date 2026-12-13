package com.chessprobe.service

import java.io.IOException

/**
 * One engine process kept by a single worker thread across many searches, instead of a process per search: starting and
 * killing Stockfish costs far more than the depth-limited precompute searches. Every search starts with `ucinewgame` and a `readyok`, which clears the hash and history, so a search gives the
 * same answer as in a fresh process. A search that times out, fails or finds the process dead discards the process
 * ([discard]) and the next search starts a new one, so stale output can never be read as the answer to a later position.
 * The process holds one slot of the engine process limit while it exists: [discard] it whenever the worker has no search
 * to run. Not for concurrent use, except that [close] may be called from another thread (a shutdown).
 */
class ReusableEngine internal constructor(
    private val service: StockfishService,
) : AutoCloseable {
    private var context: SubprocessContext? = null

    /**
     * The engine, started and handshaken if needed, with a clean state for a new search.
     *
     * @throws EngineCapacityException when no process slot became free in time.
     * @throws EngineLaunchRefusedException after shutdown, or when `require-mock` forbids the configured path.
     * @throws IOException when the engine did not complete its handshake; it has been discarded.
     */
    @Synchronized
    internal fun acquire(): SubprocessContext {
        val existing = context
        if (existing != null && (existing.isClosed() || existing.process?.isAlive != true)) discard()
        val fresh = context == null
        val ctx = context ?: service.startEngineContext()
        context = ctx
        try {
            ctx.send((if (fresh) "uci\n$UCI_OPTION_COMMANDS\n" else "") + "ucinewgame\nisready")
            service.awaitReady(ctx)
        } catch (e: Throwable) {
            discard()
            throw e
        }
        return ctx
    }

    /** Kills the current process, if any, so the next search starts a new one. Safe to call at any time. */
    @Synchronized
    fun discard() {
        context?.close()
        context = null
    }

    /** Kills the process; the engine may be used again afterwards, which starts a new one. */
    override fun close() = discard()
}
