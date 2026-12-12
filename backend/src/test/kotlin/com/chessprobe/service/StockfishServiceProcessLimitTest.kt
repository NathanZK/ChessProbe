package com.chessprobe.service

import com.chessprobe.config.StockfishProperties
import com.chessprobe.domain.continuation.ContinuationResult
import com.chessprobe.domain.continuation.SearchStatus
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import com.chessprobe.testsupport.ControlledEngineProcess
import com.chessprobe.testsupport.EngineBehavior
import com.chessprobe.testsupport.FakeEngineFleet
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.assertThrows
import java.io.IOException
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/**
 * The global Stockfish process limit: every launch path takes a slot from one pool, a slot is freed only when the
 * process has exited, and shutdown ends every live process. Engines are [ControlledEngineProcess]es whose exit
 * is decided by the test.
 */
@Timeout(60, unit = TimeUnit.SECONDS)
class StockfishServiceProcessLimitTest {
    private val fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    private val otherFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
    private val closedGates = mutableListOf<CountDownLatch>()

    private fun service(
        fleet: FakeEngineFleet,
        max: Int = 1,
        waitMs: Long = 150,
        responseMs: Long = 10_000,
        properties: StockfishProperties = StockfishProperties(maxProcesses = max),
    ) = StockfishService(
        properties = properties,
        processStarter = fleet.starter,
        engineResponseTimeoutMs = responseMs,
        processWaitMs = waitMs,
    )

    private fun closedGate() = CountDownLatch(1).also { closedGates += it }

    /** A fleet whose first [holders] processes never finish a search; later ones answer at once. */
    private fun fleetHolding(holders: Int): Pair<FakeEngineFleet, CountDownLatch> {
        val gate = closedGate()
        return FakeEngineFleet { index -> if (index < holders) EngineBehavior(goGate = gate) else EngineBehavior() } to gate
    }

    /** Occupies a slot with a search that stays open until the gate opens. */
    private fun occupy(
        service: StockfishService,
        fleet: FakeEngineFleet,
        expectedLaunches: Int = 1,
    ): Thread {
        val before = fleet.launches
        val worker = thread(isDaemon = true) { runCatching { service.analyzeMultiPv(fen, 1, 1) } }
        await {
            fleet.launches >= before + 1 &&
                fleet.processes
                    .last()
                    .commands
                    .any { it.startsWith("go") }
        }
        assertTrue(fleet.launches >= expectedLaunches)
        return worker
    }

    private fun await(
        ms: Long = 5_000,
        condition: () -> Boolean,
    ) {
        val deadline = System.nanoTime() + ms * 1_000_000
        while (!condition()) {
            check(System.nanoTime() < deadline) { "condition not met in ${ms}ms" }
            Thread.sleep(5)
        }
    }

    private fun assertSlotsFree(
        service: StockfishService,
        fleet: FakeEngineFleet,
    ) {
        await { service.limiter.liveCount == 0 && fleet.liveNow == 0 }
    }

    @org.junit.jupiter.api.AfterEach
    fun openGates() = closedGates.forEach { it.countDown() }

    // 1. The cap holds under concurrent launches from every entry point, measured on the fake processes themselves.
    @Test
    fun `live processes never exceed the cap under concurrent launches from every entry point`() {
        val fleet = FakeEngineFleet { EngineBehavior(goDelayMs = 20) }
        val service = service(fleet, max = 2, waitMs = 20_000)
        val known = ContinuationResult(SearchStatus.COMPLETED, 1, emptyList())
        val entryPoints: List<() -> Any?> =
            listOf(
                { service.analyze(fen, 1, emptyList()) },
                { service.analyzeMultiPv(fen, 1, 1) },
                { service.evaluateSingleMove(fen, "e4", 1) },
                { service.analyzeFullPv(fen, targetDepth = 1, timeoutMs = 10_000) },
                { service.resolveForcingPvContinuation(fen, QuiescenceOptions(timeoutMs = 10_000)) },
                {
                    service.batchResolveContinuations(
                        fen,
                        listOf(UUID.randomUUID() to otherFen),
                        DynamicAnalysisOptions(depth = 1, multiPv = 1),
                        known,
                    )
                },
            )
        val failures = ConcurrentLinkedQueue<Throwable>()

        val workers =
            (0 until 8).map { worker ->
                thread {
                    repeat(entryPoints.size) { round ->
                        runCatching { entryPoints[(worker + round) % entryPoints.size]() }.onFailure { failures += it }
                    }
                }
            }
        workers.forEach { it.join(60_000) }

        assertTrue(failures.isEmpty(), "no call may fail while waiting is allowed: $failures")
        assertEquals(8 * entryPoints.size, fleet.launches)
        assertTrue(fleet.maxLive <= 2, "at most 2 processes alive at once, saw ${fleet.maxLive}")
        assertTrue(fleet.maxLive >= 2, "the test must actually overlap launches")
        assertSlotsFree(service, fleet)
    }

    // 2. A slot comes back when the process has exited, not when it was asked to stop.
    @Test
    fun `capacity is released only after the process has actually exited`() {
        val fleet =
            FakeEngineFleet { index ->
                if (index ==
                    0
                ) {
                    EngineBehavior(exitOnQuit = false, exitOnDestroy = false)
                } else {
                    EngineBehavior()
                }
            }
        val service = service(fleet, max = 1)

        service.analyzeMultiPv(fen, 1, 1)
        assertTrue(fleet.processes[0].destroyed, "the service killed the process")
        assertEquals(1, service.limiter.liveCount, "a killed but still running process holds its slot")

        assertThrows<EngineCapacityException> { service.analyzeMultiPv(fen, 1, 1) }
        assertEquals(1, fleet.launches, "no second process while the first is still running")

        fleet.processes[0].exitNow()
        await { service.limiter.liveCount == 0 }
        service.analyzeMultiPv(fen, 1, 1)
        assertEquals(2, fleet.launches)
    }

    // 3. Every termination path frees the slot.
    @Test
    fun `a normal search frees its slot`() {
        val fleet = FakeEngineFleet()
        val service = service(fleet)
        service.analyzeMultiPv(fen, 1, 1)
        service.analyze(fen, 1, emptyList())
        service.evaluateSingleMove(fen, "e4", 1)
        assertSlotsFree(service, fleet)
        assertEquals(3, fleet.launches)
    }

    @Test
    fun `a stalled handshake frees its slot`() {
        val fleet = FakeEngineFleet { EngineBehavior(silentOnUci = true) }
        val service = service(fleet, responseMs = 100)
        assertThrows<IOException> { service.analyzeMultiPv(fen, 1, 1) }
        assertSlotsFree(service, fleet)
    }

    @Test
    fun `end of file mid handshake frees its slot`() {
        val fleet = FakeEngineFleet { EngineBehavior(closeAfterUciok = true) }
        val service = service(fleet)
        assertThrows<IOException> { service.analyzeMultiPv(fen, 1, 1) }
        assertSlotsFree(service, fleet)
    }

    @Test
    fun `a search that times out frees its slot`() {
        val (fleet, _) = fleetHolding(1)
        val service = service(fleet, responseMs = 100)
        assertThrows<IOException> { service.analyzeMultiPv(fen, 1, 1) }
        assertSlotsFree(service, fleet)
    }

    @Test
    fun `an interrupted search frees its slot`() {
        val (fleet, _) = fleetHolding(1)
        val service = service(fleet)
        val worker = occupy(service, fleet)
        worker.interrupt()
        worker.join(5_000)
        assertFalse(worker.isAlive)
        assertSlotsFree(service, fleet)
    }

    @Test
    fun `a start that throws frees its slot`() {
        val fleet = FakeEngineFleet()
        var first = true
        val service =
            StockfishService(
                properties = StockfishProperties(maxProcesses = 1),
                processStarter = {
                    if (first) {
                        first = false
                        throw IOException("cannot run program")
                    }
                    fleet.starter(it)
                },
                processWaitMs = 150,
            )
        assertThrows<IOException> { service.analyzeMultiPv(fen, 1, 1) }
        assertEquals(0, service.limiter.liveCount)
        service.analyzeMultiPv(fen, 1, 1)
        assertEquals(1, fleet.launches)
    }

    @Test
    fun `a batch restart gets its slot back from the process it replaces`() {
        val (fleet, _) = fleetHolding(1)
        val service = service(fleet)
        val known = ContinuationResult(SearchStatus.COMPLETED, 1, emptyList())

        val result =
            service.batchResolveContinuations(
                queryFen = fen,
                candidates = listOf(UUID.randomUUID() to otherFen),
                options = DynamicAnalysisOptions(depth = 1, multiPv = 1, watchdogTimeoutMs = 100, drainTimeoutMs = 100),
                knownQueryResult = known,
            )

        assertEquals(2, fleet.launches, "the failed search restarted the engine once")
        assertTrue(fleet.maxLive <= 1)
        assertEquals(
            SearchStatus.FAILED,
            result.candidateResults.values
                .single()
                .status,
        )
        assertSlotsFree(service, fleet)
    }

    @Test
    fun `analyzeFullPv and the forcing search free their slots`() {
        val fleet = FakeEngineFleet()
        val service = service(fleet)
        service.analyzeFullPv(fen, targetDepth = 1, timeoutMs = 5_000)
        service.resolveForcingPvContinuation(fen, QuiescenceOptions(timeoutMs = 5_000))
        assertSlotsFree(service, fleet)
        assertEquals(2, fleet.launches)
    }

    // 4. Cancellation while waiting.
    @Test
    fun `a waiter interrupted for a slot keeps its interrupt status and holds no slot`() {
        val (fleet, gate) = fleetHolding(1)
        val service = service(fleet, waitMs = 20_000)
        val holder = occupy(service, fleet)

        val failure = AtomicReference<Throwable>()
        val interruptedAfter = AtomicReference<Boolean>()
        val waiter =
            thread {
                try {
                    service.analyzeMultiPv(fen, 1, 1)
                } catch (e: Throwable) {
                    failure.set(e)
                    interruptedAfter.set(Thread.currentThread().isInterrupted)
                }
            }
        Thread.sleep(100)
        waiter.interrupt()
        waiter.join(5_000)

        assertTrue(failure.get() is InterruptedException, "an interrupted wait is a cancellation, not a capacity failure: ${failure.get()}")
        assertEquals(true, interruptedAfter.get(), "the interrupt status is restored")
        assertEquals(1, fleet.launches, "the cancelled waiter never started a process")
        assertEquals(1, service.limiter.liveCount)

        gate.countDown()
        holder.join(5_000)
        assertSlotsFree(service, fleet)
        service.analyzeMultiPv(fen, 1, 1)
    }

    // 5. analyzeFullPv uses the same launch step.
    @Test
    fun `analyzeFullPv waits for a slot and reports capacity exhaustion instead of an empty result`() {
        val (fleet, _) = fleetHolding(1)
        val service = service(fleet)
        occupy(service, fleet)

        assertThrows<EngineCapacityException> { service.analyzeFullPv(fen, targetDepth = 1, timeoutMs = 5_000) }
        assertEquals(1, fleet.launches)
    }

    @Test
    fun `analyzeFullPv honours the require-mock guard`() {
        val fleet = FakeEngineFleet()
        val service = service(fleet, properties = StockfishProperties(path = "/usr/bin/stockfish", requireMock = true))

        assertThrows<EngineLaunchRefusedException> { service.analyzeFullPv(fen, targetDepth = 1, timeoutMs = 5_000) }
        assertEquals(0, fleet.launches)
    }

    // 6. Shutdown.
    @Test
    fun `shutdown terminates every live process and refuses new launches`() {
        val (fleet, _) = fleetHolding(2)
        val service = service(fleet, max = 2)
        occupy(service, fleet)
        occupy(service, fleet, expectedLaunches = 2)
        assertEquals(2, service.limiter.liveCount)

        service.shutdown()

        assertTrue(fleet.processes.all { it.destroyed }, "every registered process was killed")
        await { service.limiter.liveCount == 0 }
        assertThrows<EngineLaunchRefusedException> { service.analyzeMultiPv(fen, 1, 1) }
        assertThrows<EngineLaunchRefusedException> { service.analyzeFullPv(fen, targetDepth = 1, timeoutMs = 1_000) }
        assertEquals(2, fleet.launches, "nothing starts after shutdown")
    }

    @Test
    fun `a launch waiting for a slot when shutdown begins is refused`() {
        val (fleet, _) = fleetHolding(1)
        val service = service(fleet, waitMs = 20_000)
        occupy(service, fleet)

        val failure = AtomicReference<Throwable>()
        val waiter = thread { runCatching { service.analyzeMultiPv(fen, 1, 1) }.onFailure { failure.set(it) } }
        Thread.sleep(100)
        service.shutdown()
        waiter.join(5_000)

        assertTrue(failure.get() is EngineLaunchRefusedException, "the waiter is refused once it gets the freed slot: ${failure.get()}")
        assertEquals(1, fleet.launches)
    }

    // 7. Work permits and the process limit.
    @Test
    fun `work permits held while waiting for a process slot do not deadlock`() {
        val permits = SimilarityConcurrencyManager(2)
        val fleet = FakeEngineFleet { EngineBehavior(goDelayMs = 50) }
        val service = service(fleet, max = 1, waitMs = 20_000)
        val done = ConcurrentLinkedQueue<Boolean>()

        val workers =
            (1..4).map {
                thread {
                    permits.withPermitOrFallback(
                        onPermitAcquired = {
                            service.analyzeMultiPv(fen, 1, 1)
                            done += true
                        },
                        onCapacityExceeded = { done += false },
                    )
                }
            }
        workers.forEach { it.join(20_000) }

        assertTrue(workers.none { it.isAlive }, "no worker is stuck")
        assertTrue(done.count { it } >= 2, "the permit holders finished their searches")
        assertTrue(fleet.maxLive <= 1)
        assertTrue(permits.isIdle(), "every permit came back")
    }

    @Test
    fun `an interactive search still gets a process while analysis, similarity and precompute hold three`() {
        val (fleet, _) = fleetHolding(3)
        val service = service(fleet, max = 4)
        repeat(3) { occupy(service, fleet, expectedLaunches = it + 1) }

        val answered = service.analyzeMultiPv(fen, 1, 1)

        assertNotNull(answered)
        assertEquals(4, fleet.launches)
    }

    // 8. Capacity exhaustion is never a successful empty result.
    @Test
    fun `every entry point reports capacity exhaustion as such`() {
        val (fleet, _) = fleetHolding(1)
        val service = service(fleet)
        occupy(service, fleet)
        val known = ContinuationResult(SearchStatus.COMPLETED, 1, emptyList())
        val entryPoints: Map<String, () -> Any?> =
            mapOf(
                "analyze" to { service.analyze(fen, 1, emptyList()) },
                "analyzeMultiPv" to { service.analyzeMultiPv(fen, 1, 1) },
                "evaluateSingleMove" to { service.evaluateSingleMove(fen, "e4", 1) },
                "analyzeFullPv" to { service.analyzeFullPv(fen, targetDepth = 1, timeoutMs = 1_000) },
                "resolveForcingPvContinuation" to { service.resolveForcingPvContinuation(fen, QuiescenceOptions(timeoutMs = 1_000)) },
                "batchResolveContinuations" to {
                    service.batchResolveContinuations(fen, listOf(UUID.randomUUID() to otherFen), DynamicAnalysisOptions(), known)
                },
            )

        entryPoints.forEach { (name, call) ->
            assertThrows<EngineCapacityException>(name) { call() }
        }
        assertEquals(1, fleet.launches)
    }

    @Test
    fun `a restart that finds no capacity keeps the results gathered so far and says why`() {
        val gate = closedGate()
        val fleet =
            FakeEngineFleet { index ->
                if (index == 0) EngineBehavior(goGate = gate, exitOnQuit = false, exitOnDestroy = false) else EngineBehavior()
            }
        val service = service(fleet, max = 1, waitMs = 100)
        val known = ContinuationResult(SearchStatus.COMPLETED, 1, emptyList())

        val result =
            service.batchResolveContinuations(
                fen,
                listOf(UUID.randomUUID() to otherFen),
                DynamicAnalysisOptions(depth = 1, multiPv = 1, watchdogTimeoutMs = 100, drainTimeoutMs = 100),
                known,
            )

        assertEquals("CAPACITY_EXCEEDED", result.fallbackReason, "capacity is not reported as an unresponsive engine")
        assertEquals(
            SearchStatus.FAILED,
            result.candidateResults.values
                .single()
                .status,
        )
        assertEquals(1, fleet.launches)
        fleet.processes[0].exitNow()
    }

    // 9. The same engine options on every launch path.
    @Test
    fun `every launch path sends Threads, Hash and Ponder before searching`() {
        val fleet = FakeEngineFleet()
        val service = service(fleet, max = 4)
        val known = ContinuationResult(SearchStatus.COMPLETED, 1, emptyList())
        val paths: Map<String, () -> Any?> =
            mapOf(
                "analyze" to { service.analyze(fen, 1, emptyList()) },
                "analyzeMultiPv" to { service.analyzeMultiPv(fen, 1, 1) },
                "evaluateSingleMove" to { service.evaluateSingleMove(fen, "e4", 1) },
                "analyzeFullPv" to { service.analyzeFullPv(fen, targetDepth = 1, timeoutMs = 5_000) },
                "resolveForcingPvContinuation" to { service.resolveForcingPvContinuation(fen, QuiescenceOptions(timeoutMs = 5_000)) },
                "batchResolveContinuations" to {
                    service.batchResolveContinuations(
                        fen,
                        listOf(UUID.randomUUID() to otherFen),
                        DynamicAnalysisOptions(depth = 1, multiPv = 1),
                        known,
                    )
                },
            )

        paths.forEach { (name, call) ->
            val before = fleet.processes.size
            call()
            val commands = fleet.processes[before].commands
            val firstGo = commands.indexOfFirst { it.startsWith("go") }
            val options = commands.take(firstGo)
            assertTrue("setoption name Threads value 1" in options, "$name sends Threads: $commands")
            assertTrue("setoption name Hash value 16" in options, "$name sends Hash: $commands")
            assertTrue("setoption name Ponder value false" in options, "$name sends Ponder: $commands")
        }
    }

    @Test
    fun `an interrupt while waiting for a slot is not turned into an empty engine result`() {
        val (fleet, _) = fleetHolding(1)
        val service = service(fleet, waitMs = 20_000)
        occupy(service, fleet)
        val outcomes =
            listOf<() -> Any?>(
                { service.analyzeFullPv(fen, targetDepth = 1, timeoutMs = 5_000) },
                { service.resolveForcingPvContinuation(fen, QuiescenceOptions(timeoutMs = 5_000)) },
            ).map { call ->
                val failure = AtomicReference<Throwable>()
                val worker = thread { runCatching { call() }.onFailure { failure.set(it) } }
                Thread.sleep(100)
                worker.interrupt()
                worker.join(5_000)
                failure.get()
            }

        assertTrue(outcomes.all { it is InterruptedException }, "each call reports the interrupt: $outcomes")
        assertEquals(1, fleet.launches)
    }

    @Test
    fun `permits, the analysis queue, the background worker and interactive calls share four processes without deadlock`() {
        val permits = SimilarityConcurrencyManager(2)
        val queue = AccountAnalysisQueue(permits, org.mockito.kotlin.mock<jakarta.persistence.EntityManager>(), capacityWaitMs = 20_000)
        val fleet = FakeEngineFleet { EngineBehavior(goDelayMs = 30) }
        val service = service(fleet, max = 4, waitMs = 20_000)
        val finished = ConcurrentLinkedQueue<String>()

        val workers =
            listOf(
                thread {
                    repeat(4) { queue.withPermit { service.analyzeMultiPv(fen, 1, 1) } }
                    finished += "analysis"
                },
                thread {
                    repeat(4) { queue.withPermit { service.analyze(fen, 1, emptyList()) } }
                    finished += "analysis2"
                },
                thread {
                    repeat(4) {
                        permits.withPermitOrFallback({ service.analyzeFullPv(fen, targetDepth = 1, timeoutMs = 10_000) }, {})
                    }
                    finished += "similarity"
                },
                // The background worker takes no permit: it waits for idle, then runs one search at a time.
                thread {
                    repeat(4) {
                        while (!permits.isIdle()) Thread.sleep(5)
                        service.resolveForcingPvContinuation(fen, QuiescenceOptions(timeoutMs = 10_000))
                    }
                    finished += "background"
                },
                thread {
                    repeat(6) { service.analyzeMultiPv(fen, 1, 1) }
                    finished += "interactive"
                },
            )
        workers.forEach { it.join(60_000) }

        assertTrue(workers.none { it.isAlive }, "every worker finished; done: $finished")
        assertTrue(fleet.maxLive <= 4, "saw ${fleet.maxLive} live processes")
        assertTrue(permits.isIdle(), "every work permit came back")
        queue.shutdown()
        assertSlotsFree(service, fleet)
    }

    @Test
    fun `a limit below one is refused at construction`() {
        assertThrows<IllegalArgumentException> { service(FakeEngineFleet(), properties = StockfishProperties(maxProcesses = 0)) }
    }

    @Test
    fun `ControlledEngineProcess only exits when told to or when it quits`() {
        val process = ControlledEngineProcess(EngineBehavior(exitOnQuit = false, exitOnDestroy = false))
        process.destroyForcibly()
        assertTrue(process.isAlive, "a held-exit process stays alive after destroy")
        process.exitNow()
        assertFalse(process.isAlive)
    }
}
