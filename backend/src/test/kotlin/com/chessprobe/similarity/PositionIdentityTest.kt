package com.chessprobe.similarity

import com.chessprobe.service.GameParserService
import org.junit.jupiter.api.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

class PositionIdentityTest {
    private fun hash(fen: String) = GameParserService.generateHash(fen)

    @Test
    fun `an en-passant square no pawn can use does not make a second position`() {
        val board = "rnbqkb1r/ppp1pppp/5n2/3p4/2PP4/8/PP2PPPP/RNBQKBNR w KQkq"

        assertEquals(hash("$board - 0 3"), hash("$board d6 0 3"))
    }

    @Test
    fun `a pinned pawn cannot capture en passant, so the square is dropped`() {
        // The white pawn on e5 may not leave the e-file: the rook on e8 looks through it at the king.
        val board = "k3r3/8/8/3pP3/8/8/8/4K3 w -"

        assertEquals(hash("$board - 0 1"), hash("$board d6 0 1"))
    }

    @Test
    fun `an en-passant capture that can be played still identifies the position`() {
        val board = "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq"

        assertNotEquals(hash("$board - 0 3"), hash("$board d6 0 3"))
        assertEquals("$board d6", PositionDocument.canonicalizeFen("$board d6 0 3"))
    }

    @Test
    fun `move counters and spacing do not matter, side and castling do`() {
        val fen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"

        assertEquals(hash(fen), hash("r3k2r/8/8/8/8/8/8/R3K2R  w KQkq - 9 40"))
        assertNotEquals(hash(fen), hash(fen.replace(" w ", " b ")))
        assertNotEquals(hash(fen), hash(fen.replace("KQkq", "KQ")))
    }
}
