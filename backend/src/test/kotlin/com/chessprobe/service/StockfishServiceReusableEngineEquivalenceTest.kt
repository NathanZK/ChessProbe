package com.chessprobe.service

import com.chessprobe.config.StockfishProperties
import com.github.bhlangonijr.chesslib.Board
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.nio.file.Path
import java.util.Random

/**
 * Proves with the real engine that reusing one process (with `ucinewgame` before each search) gives exactly the answers a
 * fresh process per search gives, in any order. Skipped unless `CHESSPROBE_TEST_STOCKFISH` names an engine binary, since the
 * binary is not part of the repository.
 */
class StockfishServiceReusableEngineEquivalenceTest {
    private val enginePath: String? = System.getenv("CHESSPROBE_TEST_STOCKFISH")

    /** Positions from seeded random legal-move walks from the start position: synthetic, repeatable, no player data. */
    private fun positions(count: Int): List<String> {
        val random = Random(20260101)
        return List(count) {
            val board = Board()
            repeat(8 + random.nextInt(50)) {
                val moves = board.legalMoves()
                if (moves.isNotEmpty() && !board.isMated && !board.isDraw) board.doMove(moves[random.nextInt(moves.size)])
            }
            board.fen
        }.filter { fen -> Board().also { it.loadFromFen(fen) }.let { !it.isMated && !it.isDraw && !it.isStaleMate } }
    }

    private data class Answers(
        val nominal: FullPvAnalysisResult,
        val forcing: PvContinuationResult,
    )

    @Test
    fun `a reused engine answers every search exactly as a fresh process does, in either order`() {
        assumeTrue(enginePath != null && Files.isExecutable(Path.of(enginePath)), "set CHESSPROBE_TEST_STOCKFISH to an engine binary")
        val service = StockfishService(properties = StockfishProperties(path = enginePath!!, maxProcesses = 2))
        val fens = positions(60)

        fun fresh(fen: String) =
            Answers(
                service.analyzeFullPv(fen, 10, 20_000),
                service.resolveForcingPvContinuation(fen, QuiescenceOptions(timeoutMs = 20_000)),
            )

        fun reused(
            fen: String,
            engine: ReusableEngine,
        ) = Answers(
            service.analyzeFullPv(fen, 10, 20_000, engine = engine),
            service.resolveForcingPvContinuation(fen, QuiescenceOptions(timeoutMs = 20_000), engine = engine),
        )

        val expected = fens.associateWith(::fresh)
        ReusableEngine(service).use { engine ->
            fens.forEach { assertEquals(expected[it], reused(it, engine), "forward order: $it") }
            fens.reversed().forEach { assertEquals(expected[it], reused(it, engine), "reverse order: $it") }
        }
    }
}
