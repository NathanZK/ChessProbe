package com.chessprobe.service.clustering

import com.chessprobe.domain.clustering.MoveVerdictReason
import com.chessprobe.domain.clustering.MoveVerdictStatus
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionMoveVerdict
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.repository.clustering.PositionMoveVerdictRepository
import com.chessprobe.service.EvalScore
import com.chessprobe.service.EvaluationLossPolicy
import com.chessprobe.service.ReusableEngine
import com.chessprobe.service.StockfishService
import com.chessprobe.service.engineNeverRan
import com.github.bhlangonijr.chesslib.Board
import org.slf4j.LoggerFactory
import org.springframework.data.domain.PageRequest
import org.springframework.stereotype.Service
import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * Judges the moves played from positions whose line is prepared, at preparation depth, into [PositionMoveVerdict]s.
 * Scores and losses are from the side to move's perspective. Never reads or writes the depth-16 analysis. Holds no
 * transaction while the engine runs and commits each move on its own, so an interrupted batch resumes from the database.
 */
@Service
class MoveVerdictService(
    private val verdictRepository: PositionMoveVerdictRepository,
    private val artifactRepository: PositionContinuationArtifactRepository,
    private val positionRepository: PositionRepository,
    private val stockfishService: StockfishService,
) {
    private val logger = LoggerFactory.getLogger(MoveVerdictService::class.java)

    /** The result of one search that reached the engine. */
    private data class Search(
        val score: EvalScore? = null,
        val failure: MoveVerdictReason? = null,
    )

    private class Batch(
        val configHash: String,
        val depth: Int,
        val searchBudgetMs: Long,
        val engine: ReusableEngine?,
        val mayContinue: () -> Boolean,
    ) {
        var written = 0
        var stopped = false
    }

    /**
     * Judges the unjudged moves of up to [BATCH_SIZE] positions with a COMPLETED line under [configHash], searching to
     * [depth] with [searchBudgetMs] per search. [mayContinue] is asked (and may block) before each move and each further
     * search; false ends the batch. The batch also ends, writing nothing for that move, when the engine cannot be
     * started, no process slot is free or the thread is interrupted. With [engine] every search runs on that kept
     * process. Returns how many verdicts were written; 0 when nothing is left.
     */
    fun judgeBatch(
        configHash: String,
        depth: Int,
        searchBudgetMs: Long,
        engine: ReusableEngine? = null,
        mayContinue: () -> Boolean,
    ): Int {
        val batch = Batch(configHash, depth, searchBudgetMs, engine, mayContinue)
        val ids =
            verdictRepository.findPositionIdsAwaitingVerdict(
                configHash,
                depth,
                PositionMoveVerdict.MAX_ATTEMPTS,
                PageRequest.of(0, BATCH_SIZE),
            )
        for (id in ids) {
            if (batch.stopped) break
            try {
                judgePosition(batch, id)
            } catch (e: InterruptedException) {
                throw e
            } catch (e: Exception) {
                logger.warn("Could not judge the moves of position {}", id, e)
            }
        }
        return batch.written
    }

    private fun judgePosition(
        batch: Batch,
        positionId: UUID,
    ) {
        val artifact = artifactRepository.findByPositionIdAndConfigHash(positionId, batch.configHash) ?: return
        val position = positionRepository.findById(positionId).orElse(null) ?: return
        val existing =
            verdictRepository.findByPositionIdInAndConfigHash(listOf(positionId), batch.configHash).associateBy { it.move }
        val pending = verdictRepository.findPlayedMoves(positionId).filter { existing[it]?.isFinal != true }
        val bestLine = BestLine(batch, artifact, position.fen)
        for (move in pending) {
            val verdict =
                existing[move]?.also { it.attempts++ }
                    ?: PositionMoveVerdict(
                        positionId = positionId,
                        configHash = batch.configHash,
                        move = move,
                        status = MoveVerdictStatus.FAILED,
                    )
            if (!batch.mayContinue() || !judge(batch, verdict, bestLine)) {
                batch.stopped = true
                return
            }
            verdict.updatedAt = Instant.now()
            verdictRepository.save(verdict)
            batch.written++
        }
    }

    /** The best line's first move and score; searched (once) only for artifacts completed without a score. */
    private inner class BestLine(
        private val batch: Batch,
        private val artifact: PositionContinuationArtifact,
        val fen: String,
    ) {
        val firstMove = artifact.nominalMoves?.substringBefore(' ')
        var score =
            EvalScore(artifact.bestEvalCp, artifact.bestEvalMate).takeIf { it.cp != null || it.mate != null }
            private set
        private var searched: Search? = null

        /** The score, searching for it if needed; null when the batch has to end. */
        fun resolve(): Search? {
            score?.let { return Search(it) }
            searched?.let { return it }
            val result = search(batch, fen, null) ?: return null
            searched = result
            result.score?.let {
                score = it
                artifactRepository.storeBestEval(artifact.id, it.cp, it.mate, Instant.now())
            }
            return result
        }
    }

    /** Fills [verdict]; false when nothing may be written for it. */
    private fun judge(
        batch: Batch,
        verdict: PositionMoveVerdict,
        bestLine: BestLine,
    ): Boolean {
        val uci = toUci(bestLine.fen, verdict.move)
        if (uci == null) {
            settle(verdict, MoveVerdictStatus.NO_VERDICT, MoveVerdictReason.ILLEGAL_MOVE)
            return true
        }
        if (uci == bestLine.firstMove) {
            record(verdict, bestLine.score, 0.0)
            return true
        }
        val needsBestSearch = bestLine.score == null
        val best = bestLine.resolve() ?: return false
        if (best.score == null) {
            settle(verdict, MoveVerdictStatus.FAILED, best.failure)
            return true
        }
        if (needsBestSearch && !batch.mayContinue()) return false
        val played = search(batch, bestLine.fen, uci) ?: return false
        if (played.score == null) {
            settle(verdict, MoveVerdictStatus.FAILED, played.failure)
        } else {
            val loss = EvaluationLossPolicy.calculateEvalLoss(best.score, played.score)
            record(verdict, played.score, loss)
        }
        return true
    }

    /** A settled comparison: EVALUATED with [loss], or NO_VERDICT when the scores cannot be compared. */
    private fun record(
        verdict: PositionMoveVerdict,
        score: EvalScore?,
        loss: Double?,
    ) {
        if (loss == null) {
            settle(verdict, MoveVerdictStatus.NO_VERDICT, MoveVerdictReason.NO_COMPARABLE_SCORE)
        } else {
            settle(verdict, MoveVerdictStatus.EVALUATED, null)
        }
        verdict.evalCp = score?.cp
        verdict.evalMate = score?.mate
        verdict.evalLoss = loss
    }

    private fun settle(
        verdict: PositionMoveVerdict,
        status: MoveVerdictStatus,
        reason: MoveVerdictReason?,
    ) {
        verdict.status = status
        verdict.reason = reason
    }

    private fun toUci(
        fen: String,
        move: String,
    ): String? =
        try {
            resolveLegalMove(Board().apply { loadFromFen(fen) }, move).toString()
        } catch (expected: IllegalArgumentException) {
            logger.warn("Stored move {} is not legal in {}", move, fen, expected)
            null
        }

    /** Null when the engine never ran or the thread was interrupted. */
    private fun search(
        batch: Batch,
        fen: String,
        move: String?,
    ): Search? {
        val started = System.nanoTime()
        val result =
            try {
                stockfishService.analyzeFullPv(fen, batch.depth, batch.searchBudgetMs, engine = batch.engine, searchMove = move)
            } catch (e: Exception) {
                if (!e.engineNeverRan()) throw e
                if (e is InterruptedException) Thread.currentThread().interrupt()
                logger.info("No engine run for a move verdict; it stays as it was", e)
                return null
            }
        if (Thread.currentThread().isInterrupted || !result.engineStarted) return null
        val score = EvalScore(result.evalCentipawns, result.mateDepth)
        if (result.achievedDepth >= batch.depth && (score.cp != null || score.mate != null)) return Search(score)
        val usedBudget = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started) >= batch.searchBudgetMs
        return Search(failure = if (usedBudget) MoveVerdictReason.TIMEOUT else MoveVerdictReason.ENGINE_ERROR)
    }

    private companion object {
        const val BATCH_SIZE = 100
    }
}
