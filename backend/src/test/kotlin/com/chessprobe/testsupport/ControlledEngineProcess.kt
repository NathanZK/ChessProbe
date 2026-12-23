package com.chessprobe.testsupport

import com.github.bhlangonijr.chesslib.Board
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.InterruptedIOException
import java.io.OutputStream
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * How one [ControlledEngineProcess] behaves.
 *
 * @property goGate every `go` waits for this latch before answering; a closed latch models a search that never ends.
 * @property goDelayMs how long every `go` waits after the gate before it answers.
 * @property silentOnUci never answers `uci`, so the handshake stalls.
 * @property closeAfterUciok closes stdout right after `uciok`, so the next read sees end of file.
 * @property closeAfterGo answers `go` with one `info` line and then closes stdout without a `bestmove`.
 * @property exitOnQuit exits when it reads `quit` or when its stdin is closed.
 * @property exitOnDestroy exits when `destroyForcibly` is called; false models a process that outlives the call.
 */
data class EngineBehavior(
    val goGate: CountDownLatch? = null,
    val goDelayMs: Long = 0,
    val silentOnUci: Boolean = false,
    val closeAfterUciok: Boolean = false,
    val closeAfterGo: Boolean = false,
    val exitOnQuit: Boolean = true,
    val exitOnDestroy: Boolean = true,
)

/**
 * A UCI engine double whose exit is an explicit [exit] future, so a test decides when the process has "exited"
 * instead of inheriting the default `Process.onExit()`, which completes as soon as `waitFor()` returns.
 *
 * Every command it reads is recorded in [commands]. Answers are synchronous with the command, except `go`,
 * which answers on its own thread after [EngineBehavior.goGate].
 */
class ControlledEngineProcess(
    private val behavior: EngineBehavior = EngineBehavior(),
) : Process() {
    /** Completed once, by [exitNow]; this is what `Process.onExit()` returns. */
    val exit = CompletableFuture<Process>()

    /** Every command line the service sent, in order. */
    val commands = CopyOnWriteArrayList<String>()

    /** True once `destroyForcibly` or `destroy` was called. */
    @Volatile
    var destroyed = false
        private set

    private val stdout = QueueInputStream()
    private var fen = Board().fen
    private val lineBuffer = StringBuilder()

    private val stdin =
        object : OutputStream() {
            @Synchronized
            override fun write(b: Int) {
                if (b == '\n'.code) {
                    val line = lineBuffer.toString().trim()
                    lineBuffer.setLength(0)
                    if (line.isNotEmpty()) handle(line)
                } else {
                    lineBuffer.append(b.toChar())
                }
            }

            override fun close() {
                if (behavior.exitOnQuit) exitNow()
            }
        }

    /**
     * Runs once, just before [exit] completes and so before anything waiting on it (such as the limiter's slot
     * release) can run; a test uses it to count a process as dead no later than its slot is free.
     */
    @Volatile
    var beforeExit: () -> Unit = {}
    private val exiting = AtomicBoolean()

    /** Marks the process as exited: stdout reaches end of file and [exit] completes. */
    fun exitNow() {
        stdout.eof()
        if (exiting.compareAndSet(false, true)) beforeExit()
        exit.complete(this)
    }

    private fun handle(line: String) {
        commands.add(line)
        when {
            line == "uci" ->
                if (!behavior.silentOnUci) {
                    stdout.emit("uciok")
                    if (behavior.closeAfterUciok) stdout.eof()
                }
            line == "isready" -> stdout.emit("readyok")
            line.startsWith("position fen ") -> fen = line.removePrefix("position fen ").substringBefore(" moves ")
            line.startsWith("go") -> thread(isDaemon = true, name = "controlled-engine-go") { answerGo(line) }
            line == "quit" -> if (behavior.exitOnQuit) exitNow()
        }
    }

    private fun answerGo(line: String) {
        try {
            behavior.goGate?.await()
            if (behavior.goDelayMs > 0) Thread.sleep(behavior.goDelayMs)
        } catch (_: InterruptedException) {
            return
        }
        val depth = Regex("depth (\\d+)").find(line)?.groupValues?.get(1) ?: "1"
        val move =
            Board()
                .apply { loadFromFen(fen) }
                .legalMoves()
                .first()
                .toString()
        stdout.emit("info depth $depth seldepth $depth multipv 1 score cp 20 nodes 100 nps 1000 tbhits 0 time 1 pv $move")
        if (behavior.closeAfterGo) {
            stdout.eof()
            return
        }
        stdout.emit("bestmove $move")
    }

    override fun getOutputStream(): OutputStream = stdin

    override fun getInputStream(): InputStream = stdout

    override fun getErrorStream(): InputStream = ByteArrayInputStream(ByteArray(0))

    override fun onExit(): CompletableFuture<Process> = exit

    override fun waitFor(): Int {
        exit.get()
        return 0
    }

    /** Never blocks: the services under test wait for a quit with a real grace period this would only slow down. */
    override fun waitFor(
        timeout: Long,
        unit: TimeUnit,
    ): Boolean = exit.isDone

    override fun exitValue(): Int = if (exit.isDone) 0 else throw IllegalThreadStateException("running")

    override fun isAlive(): Boolean = !exit.isDone

    override fun destroy() {
        destroyForcibly()
    }

    override fun destroyForcibly(): Process {
        destroyed = true
        // A killed process closes its pipes even if the operating system has not reaped it yet.
        stdout.eof()
        if (behavior.exitOnDestroy) exitNow()
        return this
    }

    private class QueueInputStream : InputStream() {
        private val bytes = LinkedBlockingQueue<Int>()

        @Volatile
        private var ended = false

        fun emit(line: String) = "$line\n".forEach { bytes.put(it.code) }

        fun eof() = bytes.put(-1)

        override fun read(): Int {
            if (ended) return -1
            val next =
                try {
                    bytes.take()
                } catch (e: InterruptedException) {
                    Thread.currentThread().interrupt()
                    throw InterruptedIOException("interrupted").also { it.initCause(e) }
                }
            if (next == -1) ended = true
            return next
        }

        /** Returns what is available after the first byte instead of blocking for a full buffer, like a pipe. */
        override fun read(
            buffer: ByteArray,
            offset: Int,
            length: Int,
        ): Int {
            if (length == 0) return 0
            val first = read()
            if (first == -1) return -1
            buffer[offset] = first.toByte()
            var count = 1
            while (count < length) {
                val next = bytes.peek() ?: break
                if (next == -1) break
                buffer[offset + count++] = bytes.poll()!!.toByte()
            }
            return count
        }
    }
}

/**
 * Starts [ControlledEngineProcess]es and measures, independently of the service under test, how many are alive at
 * once. Use [starter] as `StockfishService(processStarter = ...)`.
 *
 * @param behaviorFor the behavior of the process with the given zero-based launch index.
 */
class FakeEngineFleet(
    private val behaviorFor: (Int) -> EngineBehavior = { EngineBehavior() },
) {
    val processes = CopyOnWriteArrayList<ControlledEngineProcess>()
    private val launched = AtomicInteger()
    private val live = AtomicInteger()
    private val peak = AtomicInteger()

    /** Processes started so far, all of them already in [processes]. */
    val launches: Int get() = processes.size

    /** Highest number of started processes that had not exited at the same moment. */
    val maxLive: Int get() = peak.get()

    /** Processes started and not yet exited. */
    val liveNow: Int get() = live.get()

    val starter: (List<String>) -> Process = {
        val process = ControlledEngineProcess(behaviorFor(launched.getAndIncrement()))
        peak.accumulateAndGet(live.incrementAndGet()) { a, b -> maxOf(a, b) }
        process.beforeExit = { live.decrementAndGet() }
        processes.add(process)
        process
    }
}
