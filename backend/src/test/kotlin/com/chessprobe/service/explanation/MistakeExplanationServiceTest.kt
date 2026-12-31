package com.chessprobe.service.explanation

import com.chessprobe.service.EngineUnavailableException
import com.chessprobe.service.FullPvAnalysisResult
import com.chessprobe.service.StockfishService
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.argThat
import org.mockito.kotlin.eq
import org.mockito.kotlin.mock
import org.mockito.kotlin.never
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import org.springframework.web.server.ResponseStatusException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class MistakeExplanationServiceTest {
    private val engine = mock<StockfishService>()
    private val service = MistakeExplanationService(engine)
    private val fen = "3r2k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"

    private fun searching(
        side: String,
        depth: Int,
        result: FullPvAnalysisResult,
    ) {
        whenever(engine.analyzeFullPv(argThat { split(" ")[1] == side }, eq(depth), any(), anyOrNull(), any(), anyOrNull(), anyOrNull()))
            .thenReturn(result)
    }

    private fun bothDepths(
        best: (Int) -> FullPvAnalysisResult,
        reply: (Int) -> FullPvAnalysisResult,
    ) = listOf(16, 20).forEach {
        searching("w", it, best(it))
        searching("b", it, reply(it))
    }

    private val luft = { depth: Int -> FullPvAnalysisResult(depth, listOf("h2h3", "h7h6", "a1c1", "g8h7"), 0) }

    @Test
    fun `names the mate in SAN, the scores of the reply turned to the player's side`() {
        bothDepths(luft) { FullPvAnalysisResult(it, listOf("d8d1"), isMate = true, mateDepth = 1) }

        val answer = service.explain(fen, "Ra7")

        assertEquals(listOf("Rd1#"), answer.reply)
        assertEquals("Rd1#", answer.idea?.move)
        assertEquals(1, answer.idea?.mateIn)
    }

    @Test
    fun `shows a quiet reply without an idea, five moves of it at most`() {
        bothDepths(luft) { FullPvAnalysisResult(it, listOf("d8d2", "g1f1", "d2c2", "g2g3", "h7h6", "a6a8"), 150) }

        val answer = service.explain(fen, "Ra6")

        assertEquals(listOf("Rd2", "Kf1", "Rc2", "g3", "h6"), answer.reply)
        assertNull(answer.idea)
    }

    @Test
    fun `stops the line before the player's best move turns up in it`() {
        bothDepths(luft) { FullPvAnalysisResult(it, listOf("d8d2", "g1f1", "d2c2", "h2h3", "h7h6"), 150) }

        assertEquals(listOf("Rd2", "Kf1", "Rc2"), service.explain(fen, "Ra6").reply)
    }

    @Test
    fun `keeps a line in which only the opponent plays a move like the best one, and cuts at the best move of either depth`() {
        val ladder = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"
        val best = { depth: Int -> FullPvAnalysisResult(depth, listOf(if (depth == 16) "h2h3" else "g2g3", "g8f8", "a1c1", "f8e7"), 0) }
        bothDepths(best) { FullPvAnalysisResult(it, listOf("h7h6", "g1f1", "g8h7", "h2h3", "h7g6"), 150) }
        assertEquals(listOf("h6", "Kf1", "Kh7"), service.explain(ladder, "Ra5").reply)

        bothDepths(best) { FullPvAnalysisResult(it, listOf("h7h6", "g1f1", "g8h7", "g2g3", "h7g6"), 150) }
        assertEquals(listOf("h6", "Kf1", "Kh7"), service.explain(ladder, "Ra5").reply)
    }

    @Test
    fun `explains one mistake at a time, and the next when that one is done`() {
        val running = AtomicInteger()
        val most = AtomicInteger()
        whenever(engine.analyzeFullPv(any(), any(), any(), anyOrNull(), any(), anyOrNull(), anyOrNull())).thenAnswer {
            most.accumulateAndGet(running.incrementAndGet(), ::maxOf)
            Thread.sleep(30)
            running.decrementAndGet()
            FullPvAnalysisResult(0, emptyList())
        }

        val asked = (1..4).map { CompletableFuture.supplyAsync { runCatching { service.explain(fen, "Ra6") } } }

        // A place never given back would keep the later ones waiting, and refuse them.
        asked.forEach { assertFalse(it.get(10, TimeUnit.SECONDS).exceptionOrNull() is ResponseStatusException) }
        assertTrue(most.get() <= 2, "two searches belong to one explanation, but ${most.get()} ran together")
    }

    @Test
    fun `says nothing, and saves the slow search, when the move is no clear mistake`() {
        bothDepths(luft) { FullPvAnalysisResult(it, listOf("d8d2", "g1f1"), 20) }

        assertEquals(emptyList<String>(), service.explain(fen, "Ra6").reply)
        verify(engine, never()).analyzeFullPv(any(), eq(20), any(), anyOrNull(), any(), anyOrNull(), anyOrNull())
    }

    @Test
    fun `says nothing when a search fails or stops early`() {
        bothDepths(luft) { FullPvAnalysisResult(if (it == 20) 12 else it, listOf("d8d2", "g1f1"), 150) }
        assertEquals(emptyList<String>(), service.explain(fen, "Ra6").reply)

        bothDepths(luft) { FullPvAnalysisResult(0, emptyList()) }
        assertEquals(emptyList<String>(), service.explain(fen, "Ra6").reply)
    }

    @Test
    fun `refuses an illegal move and a missing engine`() {
        assertThrows(IllegalArgumentException::class.java) { service.explain(fen, "Ra9") }
        whenever(engine.isEngineMissing()).thenReturn(true)
        assertThrows(EngineUnavailableException::class.java) { service.explain(fen, "Ra7") }
    }
}
