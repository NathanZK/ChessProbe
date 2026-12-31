package com.chessprobe.service.explanation

import com.chessprobe.dto.MistakeExplanationResponse
import com.chessprobe.dto.MistakeIdea
import com.chessprobe.service.EvalScore
import com.chessprobe.service.StockfishService
import com.chessprobe.service.requireEngine
import com.github.bhlangonijr.chesslib.move.MoveList
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.web.server.ResponseStatusException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

/** Says what a mistake allowed or missed, when two search depths agree on it. */
@Service
class MistakeExplanationService(
    private val stockfishService: StockfishService,
) {
    /**
     * Explains playing [move] (SAN) in [fen]. Blocks on the engine, two searches at a time; stores nothing.
     *
     * An empty answer is the honest one whenever the evidence is thin, a search that failed included.
     *
     * @throws ResponseStatusException 503 when the explanations asked for before this one take too long.
     * @throws IllegalArgumentException when [fen] cannot be loaded or [move] is not legal there.
     */
    fun explain(
        fen: String,
        move: String,
    ): MistakeExplanationResponse {
        val played =
            try {
                MoveList(fen).apply { addSanMove(move, true, true) }
            } catch (e: Exception) {
                throw IllegalArgumentException("Illegal or unparseable move '$move' for FEN '$fen'", e)
            }
        stockfishService.requireEngine()
        val after = played.fen
        val uci = played.last().toString()
        // shortcut: one explanation at a time for everyone, a fair queue per user if many practise on one server.
        if (!oneAtATime.tryAcquire(QUEUE_MS, TimeUnit.MILLISECONDS)) throw ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE)
        return try {
            search(fen, after, uci)
        } finally {
            oneAtATime.release()
        }
    }

    private fun search(
        fen: String,
        after: String,
        uci: String,
    ): MistakeExplanationResponse {
        val shallow = lines(fen, after, SHALLOW_DEPTH) ?: return NOTHING
        // Most moves asked about end here, so the slow search runs only for something that may be shown.
        if (MistakeExplainer.strongestReply(shallow, shallow) == null && MistakeExplainer.idea(fen, uci, shallow, shallow) == null) {
            return NOTHING
        }
        val deep = lines(fen, after, DEEP_DEPTH) ?: return NOTHING
        return MistakeExplanationResponse(
            reply = MistakeExplainer.strongestReply(shallow, deep)?.let { toSan(after, shownPart(it, shallow, deep)) }.orEmpty(),
            idea = MistakeExplainer.idea(fen, uci, shallow, deep)?.let { toResponse(it, fen, after) },
        )
    }

    /** The start of [reply], up to where the player would play the best move after all: seeing it there gives it away. */
    private fun shownPart(
        reply: List<String>,
        shallow: MistakeLines,
        deep: MistakeLines,
    ): List<String> {
        val answers = setOf(shallow.best.moves.first(), deep.best.moves.first())
        val given = reply.withIndex().firstOrNull { (ply, move) -> ply % 2 == 1 && move in answers }?.index ?: reply.size
        return reply.take(minOf(given, SHOWN_PLIES))
    }

    private fun toResponse(
        idea: ChessIdea,
        before: String,
        after: String,
    ) = MistakeIdea(
        kind = idea.kind,
        move = toSan(if (idea.kind.revealsBestMove) before else after, listOf(idea.move)).single(),
        piece = idea.piece?.name,
        square = idea.square?.name?.lowercase(),
        forPawn = idea.forPawn,
        targets = idea.targets.map { it.name },
        mateIn = idea.mateIn,
        revealsBestMove = idea.kind.revealsBestMove,
    )

    private fun lines(
        before: String,
        after: String,
        depth: Int,
    ): MistakeLines? {
        val best = CompletableFuture.supplyAsync { search(before, depth) }
        val reply = search(after, depth)?.let { ScoredLine(it.moves, EvalScore(it.score.cp?.unaryMinus(), it.score.mate?.unaryMinus())) }
        return MistakeLines(best.join() ?: return null, reply ?: return null)
    }

    /** The line from [fen] as its side to move sees it; null when the search did not reach [depth]. */
    private fun search(
        fen: String,
        depth: Int,
    ): ScoredLine? {
        val found = stockfishService.analyzeFullPv(fen, depth, TIMEOUT_MS)
        if (found.moves.isEmpty() || (found.achievedDepth < depth && !found.isMate)) return null
        return ScoredLine(found.moves, EvalScore(found.evalCentipawns, found.mateDepth))
    }

    private fun toSan(
        fen: String,
        moves: List<String>,
    ): List<String> = MoveList(fen).apply { loadFromText(moves.joinToString(" ")) }.toSanArray().toList()

    private val oneAtATime = Semaphore(1, true)

    private companion object {
        val NOTHING = MistakeExplanationResponse()
        const val SHALLOW_DEPTH = 16
        const val DEEP_DEPTH = 20
        const val TIMEOUT_MS = 15_000L

        /** How long a request waits for the ones before it. */
        const val QUEUE_MS = 15_000L

        /** The reply and two moves each: enough to see what it wins, short enough to follow. */
        const val SHOWN_PLIES = 5
    }
}
