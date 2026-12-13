package com.chessprobe.service

import com.chessprobe.config.StockfishProperties
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.testsupport.EngineBehavior
import com.chessprobe.testsupport.FakeEngineFleet
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * One engine process kept by the precompute worker across its searches: it starts once, every search starts from a clean
 * engine state (`ucinewgame`), and a search that does not end cleanly never leaves a process behind that could answer the
 * next position with stale output.
 */
@Timeout(20, unit = TimeUnit.SECONDS)
class StockfishServiceReusableEngineTest {
    private val fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    private val gates = mutableListOf<CountDownLatch>()

    @AfterEach
    fun openGates() = gates.forEach { it.countDown() }

    private fun service(fleet: FakeEngineFleet) =
        StockfishService(
            properties = StockfishProperties(maxProcesses = 2),
            processStarter = fleet.starter,
            engineResponseTimeoutMs = 2_000,
            processWaitMs = 500,
        )

    private fun closedGate() = CountDownLatch(1).also { gates += it }

    @Test
    fun `both searches of several positions use one process and each starts with ucinewgame`() {
        val fleet = FakeEngineFleet()
        val service = service(fleet)
        ReusableEngine(service).use { engine ->
            repeat(3) {
                assertEquals(10, service.analyzeFullPv(fen, 10, 2_000, engine = engine).achievedDepth)
                service.resolveForcingPvContinuation(fen, QuiescenceOptions(), engine = engine)
            }
            assertEquals(1, fleet.launches, "one process for all six searches")
            assertFalse(fleet.processes.single().destroyed, "kept alive between searches")
            val commands = fleet.processes.single().commands
            val goIndexes = commands.indices.filter { commands[it].startsWith("go") }
            assertEquals(6, goIndexes.size)
            goIndexes.forEach { go ->
                val previous = commands.subList(0, go).last { it == "ucinewgame" || it.startsWith("go") }
                assertEquals("ucinewgame", previous, "ucinewgame precedes the search at $go: $commands")
            }
            assertEquals(1, commands.count { it == "uci" }, "the handshake happens once")
        }
        assertTrue(fleet.processes.single().destroyed, "closing the engine kills the process")
    }

    @Test
    fun `without an engine each search still uses its own process`() {
        val fleet = FakeEngineFleet()
        val service = service(fleet)
        service.analyzeFullPv(fen, 10, 2_000)
        service.resolveForcingPvContinuation(fen, QuiescenceOptions())
        assertEquals(2, fleet.launches)
    }

    @Test
    fun `a search that times out kills the process and the next search starts a fresh one`() {
        val gate = closedGate()
        val fleet = FakeEngineFleet { index -> if (index == 0) EngineBehavior(goGate = gate) else EngineBehavior() }
        val service = service(fleet)
        ReusableEngine(service).use { engine ->
            val timedOut = service.analyzeFullPv(fen, 10, 200, engine = engine)
            assertEquals(0, timedOut.achievedDepth)
            assertTrue(fleet.processes[0].destroyed, "the process that missed its answer is killed, not reused")
            gate.countDown()

            assertEquals(10, service.analyzeFullPv(fen, 10, 2_000, engine = engine).achievedDepth)
            assertEquals(2, fleet.launches)
            assertFalse(fleet.processes[1].destroyed)
        }
    }

    @Test
    fun `a forcing search whose output ends before bestmove is an engine error and the process is discarded`() {
        val fleet = FakeEngineFleet { EngineBehavior(closeAfterGo = true) }
        val service = service(fleet)
        ReusableEngine(service).use { engine ->
            val result = service.resolveForcingPvContinuation(fen, QuiescenceOptions(), engine = engine)
            assertEquals(TerminationReason.ENGINE_ERROR, result.terminationReason)
            assertTrue(fleet.processes.single().destroyed)
        }
    }

    @Test
    fun `closing the engine frees its process slot`() {
        val fleet = FakeEngineFleet()
        val service = service(fleet)
        val engine = ReusableEngine(service)
        service.analyzeFullPv(fen, 10, 2_000, engine = engine)
        assertEquals(1, fleet.liveNow)
        engine.close()
        assertEquals(0, fleet.liveNow)
        engine.close() // closing twice is harmless
    }

    @Test
    fun `an engine that was released is started again on next use`() {
        val fleet = FakeEngineFleet()
        val service = service(fleet)
        ReusableEngine(service).use { engine ->
            service.analyzeFullPv(fen, 10, 2_000, engine = engine)
            engine.discard()
            assertEquals(0, fleet.liveNow, "released while idle: no slot held")
            assertEquals(10, service.analyzeFullPv(fen, 10, 2_000, engine = engine).achievedDepth)
            assertEquals(2, fleet.launches)
        }
    }
}
