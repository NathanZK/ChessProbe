package com.chessprobe.service.weakness

import com.chessprobe.domain.GamePhase
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.dto.WeaknessDescription
import com.chessprobe.service.ObjectiveWeaknessAnalyzer
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.mock

class WeaknessDescriberTest {
    /** The phase is read from the stubbed position's "FEN", which is just the phase's name. */
    private val analyzer =
        mock<ObjectiveWeaknessAnalyzer> {
            on { classifyPhase(any(), any()) } doAnswer { it.getArgument<String>(0) }
        }

    private fun mistake(
        phase: GamePhase,
        color: String,
        move: Int,
    ): PositionOccurrence =
        mock {
            val position = mock<com.chessprobe.domain.Position> { on { fen }.thenReturn(phase.name) }
            on { this.position }.thenReturn(position)
            on { playerColor }.thenReturn(color)
            on { plyNumber }.thenReturn(move * 2 - 1)
        }

    @Test
    fun `names what two thirds of the mistakes share, and their median move`() {
        val mistakes =
            listOf(
                mistake(GamePhase.MIDDLEGAME, "WHITE", 12),
                mistake(GamePhase.MIDDLEGAME, "WHITE", 40),
                mistake(GamePhase.ENDGAME, "BLACK", 14),
            )

        assertEquals(WeaknessDescription(GamePhase.MIDDLEGAME, "WHITE", 14), describeWeakness(mistakes, analyzer))
    }

    @Test
    fun `leaves out what fewer than two thirds share`() {
        val mistakes =
            listOf(
                mistake(GamePhase.OPENING, "WHITE", 8),
                mistake(GamePhase.ENDGAME, "BLACK", 41),
            )

        assertEquals(WeaknessDescription(null, null, null), describeWeakness(mistakes, analyzer))
    }
}
