package com.chessprobe.service.explanation

import com.chessprobe.service.EvalScore
import com.github.bhlangonijr.chesslib.PieceType
import com.github.bhlangonijr.chesslib.Square
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Every position here is invented, and small enough to check by eye. */
class MistakeExplainerTest {
    private fun line(
        moves: String,
        cp: Int? = null,
        mate: Int? = null,
    ) = ScoredLine(moves.split(" "), EvalScore(cp, mate))

    private fun idea(
        fen: String,
        played: String,
        best: ScoredLine,
        reply: ScoredLine,
        deeper: MistakeLines = MistakeLines(best, reply),
    ) = MistakeExplainer.idea(fen, played, MistakeLines(best, reply), deeper)

    // The rook leaves the back rank.
    private val backRank = "3r2k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1"
    private val luft = line("h2h3 h7h6 a1c1 g8h7", cp = 0)

    @Test
    fun `a mate in one is what the move allowed`() {
        val found = idea(backRank, "a1a7", luft, line("d8d1", mate = -1))

        assertEquals(ChessIdeaKind.ALLOWS_MATE, found?.kind)
        assertEquals("d8d1", found?.move)
        assertEquals(1, found?.mateIn)
        assertTrue(found!!.givesCheck)
        assertFalse(found.kind.revealsBestMove)
    }

    @Test
    fun `a mate too far away to see is not claimed`() {
        assertNull(idea(backRank, "a1a7", luft, line("d8d1", mate = -9)))
    }

    @Test
    fun `nothing is claimed when the depths disagree on the reply`() {
        val deeper = MistakeLines(luft, line("d8d2", mate = -2))

        assertNull(idea(backRank, "a1a7", luft, line("d8d1", mate = -1), deeper))
        assertNull(MistakeExplainer.strongestReply(MistakeLines(luft, line("d8d1", mate = -1)), deeper))
    }

    @Test
    fun `nothing is claimed in a game already lost, still won, or hardly changed`() {
        val mated = line("d8d1", mate = -1)
        assertNull(idea(backRank, "a1a7", line("h2h3 h7h6", cp = -600), mated))
        assertNull(idea("4k3/8/3p4/8/8/5N2/8/4K3 w - - 0 1", "f3e5", line("f3d4 e8d7 e1d2", cp = 900), takesKnight(cp = 500)))
        assertNull(idea("4k3/8/3p4/8/8/5N2/8/4K3 w - - 0 1", "f3e5", line("f3d4 e8d7 e1d2", cp = 20), takesKnight(cp = -50)))
    }

    @Test
    fun `a short mate that was let go is a missed mate, and gives the answer away`() {
        val fen = "6k1/5ppp/8/8/8/1q6/5PPP/3R2K1 w - - 0 1"
        val found = idea(fen, "h2h3", line("d1d8", mate = 1), line("b3d1 g1h2 d1d2 h2g3", cp = -900))

        assertEquals(ChessIdeaKind.MISSED_MATE, found?.kind)
        assertEquals("d1d8", found?.move)
        assertTrue(found!!.kind.revealsBestMove)
        assertNull(idea(fen, "h2h3", line("d1d8", mate = 7), line("b3d1 g1h2 d1d2 h2g3", cp = -900)))
    }

    private fun takesKnight(cp: Int) = line("d6e5 e1e2 e8e7 e2e3 e7e6", cp = cp)

    @Test
    fun `a knight put where a pawn takes it moved into the capture`() {
        val found =
            idea("4k3/8/3p4/8/8/5N2/8/4K3 w - - 0 1", "f3e5", line("f3d4 e8d7 e1d2 d7c7", cp = 200), takesKnight(cp = -200))

        assertEquals(ChessIdeaKind.MOVED_INTO_CAPTURE, found?.kind)
        assertEquals(PieceType.KNIGHT, found?.piece)
        assertEquals(Square.E5, found?.square)
        assertFalse(found!!.forPawn)
    }

    @Test
    fun `a knight lost in a game that stays level is not what was wrong`() {
        val level = takesKnight(cp = -10)

        assertNull(idea("4k3/8/3p4/8/8/5N2/8/4K3 w - - 0 1", "f3e5", line("f3d4 e8d7 e1d2 d7c7", cp = 500), level))
    }

    @Test
    fun `an even trade on the new square is no piece lost`() {
        val fen = "4k3/8/3b4/8/3P4/5N2/8/4K3 w - - 0 1"

        assertNull(idea(fen, "f3e5", line("e1e2 e8e7 e2e3 e7e6", cp = 100), line("d6e5 d4e5 e8e7 e1e2 e7e6", cp = -100)))
    }

    private val looseBishop = "4k3/8/8/2p5/3B4/8/7P/4K3 w - - 0 1"
    private val takesBishop = line("c5d4 e1e2 e8e7 e2d3", cp = -200)

    @Test
    fun `a bishop attacked before the move and left there was left attacked`() {
        val found = idea(looseBishop, "h2h3", line("d4e3 e8e7 e1e2 e7e6", cp = 200), takesBishop)

        assertEquals(ChessIdeaKind.LEFT_ATTACKED, found?.kind)
        assertEquals(PieceType.BISHOP, found?.piece)
        assertEquals(Square.D4, found?.square)
    }

    @Test
    fun `a bishop the best move loses too is not why the move was wrong`() {
        assertNull(idea(looseBishop, "h2h3", line("e1e2 c5d4 e2d3 e8e7 d3d4 e7e6 h2h3", cp = 0), takesBishop))
    }

    @Test
    fun `a bishop the best move gives up for a rook is not why the move was wrong`() {
        val takesRook = line("g2a8 c5d4 e3d3 e8d7", cp = 200)
        val savesRook = line("c5d4 e3e2 a8b8 e2d3 e8d7", cp = -400)

        assertNull(idea("r3k3/8/8/2p1p3/3B4/4K3/6BP/8 w - - 0 1", "h2h3", takesRook, savesRook))
    }

    @Test
    fun `a bishop that lost its guard with this move was not already attacked`() {
        val fen = "3rk3/8/8/8/3B4/5N2/7P/4K3 w - - 0 1"

        assertNull(idea(fen, "f3g5", line("e1e2 e8e7 e2e3 d8d7", cp = 300), line("d8d4 e1e2 e8e7 e2e3 d4d8", cp = -200)))
    }

    @Test
    fun `a guarded knight that took a pawn is not simply won`() {
        val fen = "3r2k1/5ppp/3p4/4p3/8/5N2/5PPP/4R1K1 w - - 0 1"

        // Taking back would allow mate on d1, which is another idea than "Pawn takes knight wins it".
        assertNull(idea(fen, "f3e5", line("h2h3 h7h6 f3d2 g8f8", cp = 0), line("d6e5 g1f1 d8d4 h2h3 g8f8", cp = -200)))
    }

    @Test
    fun `a piece lost for another piece or for two pawns is not one idea`() {
        // The bishop had to be let go for a rook: too much happens for "your bishop was attacked".
        val found =
            idea(
                "3rk3/8/8/2p5/3B4/8/7P/3RK3 w - - 0 1",
                "h2h3",
                line("d4e3 d8d1 e1d1 e8e7 d1e2", cp = 200),
                line("c5d4 d1d4 d8d4 e1e2 e8e7 e2e3", cp = -500),
            )
        assertEquals(ChessIdeaKind.LEFT_ATTACKED, found?.kind)
        assertTrue(found!!.forPawn)
        assertNull(
            idea(
                "3rk3/8/8/2p5/3B4/2P5/7P/3RK3 w - - 0 1",
                "h2h3",
                line("d4e3 d8d1 e1d1 e8e7 d1e2", cp = 200),
                line("c5d4 c3d4 d8d4 d1d4 e8e7 e1e2", cp = -200),
            ),
        )
    }

    @Test
    fun `a knight check that also attacks the rook is a fork`() {
        val found =
            idea(
                "4k3/8/8/8/1n6/8/7P/R3K3 w - - 0 1",
                "h2h3",
                line("e1d2 e8d7 d2c3 b4d5", cp = 200),
                line("b4c2 e1d2 c2a1 h3h4 e8e7 h4h5", cp = -300),
            )

        assertEquals(ChessIdeaKind.ALLOWS_FORK, found?.kind)
        assertEquals(listOf(PieceType.KING, PieceType.ROOK), found?.targets)
        assertEquals(PieceType.ROOK, found?.piece)
    }

    @Test
    fun `a forking knight that can be taken is no fork`() {
        assertNull(
            idea(
                "4k3/8/8/8/1n6/8/7P/R2BK3 w - - 0 1",
                "h2h3",
                line("e1d2 e8d7 d2c3 b4d5", cp = 200),
                line("b4c2 e1d2 c2a1 h3h4 e8e7 h4h5", cp = -200),
            ),
        )
    }

    @Test
    fun `an undefended rook left standing is a missed capture, a defended one is not`() {
        val best = line("d1d5 e8e7 e1e2 e7e6", cp = 500)
        val even = line("d5d1 e2d1 e8e7 d1e2 e7e6", cp = 0)

        assertEquals(ChessIdeaKind.MISSED_CAPTURE, idea("4k3/8/8/3r4/8/8/8/3RK3 w - - 0 1", "e1e2", best, even)?.kind)
        assertNull(
            idea("4k3/8/4p3/3r4/8/8/8/3RK3 w - - 0 1", "e1e2", line("d1d5 e6d5 e1d2 e8d7", cp = 100), line("d5d1 e2d1 e8e7 d1e2", cp = 0)),
        )
    }

    @Test
    fun `a knight taken with the queen instead of the pawn is no missed capture`() {
        val fen = "3qk3/8/4p3/3N3b/8/8/4N3/4K3 b - - 0 1"
        val takesWithPawn = line("e6d5 e2f4 h5f7 e1f2 e8e7 f4d3", cp = 500)

        // The queen is hit on d5 and the bishop falls, but the knight was not overlooked.
        assertNull(idea(fen, "d8d5", takesWithPawn, line("e2f4 d5d7 f4h5 d7d6 e1f2 e8e7", cp = 200)))
    }

    @Test
    fun `a fork that was there to play is a missed fork`() {
        val found =
            idea(
                "r3k3/7p/8/1N6/8/8/8/4K3 w - - 0 1",
                "e1e2",
                line("b5c7 e8d7 c7a8 h7h6 e1e2 h6h5", cp = 250),
                line("e8d7 e2e3 d7c6 b5d4", cp = -200),
            )

        assertEquals(ChessIdeaKind.MISSED_FORK, found?.kind)
        assertEquals(PieceType.ROOK, found?.piece)
    }

    @Test
    fun `a mistake that loses no material has no idea, but its reply can be shown`() {
        val quiet = MistakeLines(line("h2h3 h7h6 a1c1 g8h7", cp = 50), line("d8d2 g1f1 d2c2 h2h3", cp = -100))

        assertNull(MistakeExplainer.idea(backRank, "a1a6", quiet, quiet))
        assertEquals("d8d2", MistakeExplainer.strongestReply(quiet, quiet)?.first())
    }

    @Test
    fun `a reply that answers the best move as well is not shown`() {
        val same = MistakeLines(line("h2h3 d8d2 a1c1 g8h7", cp = 50), line("d8d2 g1f1 d2c2 h2h3", cp = -100))

        assertNull(MistakeExplainer.strongestReply(same, same))
    }

    @Test
    fun `a line still in the middle of an exchange is counted for nothing`() {
        val cut = line("c5d4", cp = -200)

        assertNull(idea(looseBishop, "h2h3", line("d4e3 e8e7 e1e2 e7e6", cp = 200), cut))
        assertNotNull(MistakeExplainer.strongestReply(MistakeLines(line("d4e3", cp = 200), cut), MistakeLines(line("d4e3", cp = 200), cut)))
    }
}
