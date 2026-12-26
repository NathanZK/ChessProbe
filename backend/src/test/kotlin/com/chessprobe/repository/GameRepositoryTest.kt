package com.chessprobe.repository

import com.chessprobe.domain.AppUser
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Game
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest
import org.springframework.data.domain.PageRequest
import org.springframework.data.domain.Sort
import org.springframework.test.context.ActiveProfiles
import java.time.Instant

@DataJpaTest
@ActiveProfiles("test")
class GameRepositoryTest {
    @Autowired
    private lateinit var gameRepository: GameRepository

    @Autowired
    private lateinit var chessAccountRepository: ChessAccountRepository

    @Autowired
    private lateinit var appUserRepository: AppUserRepository

    @Test
    fun `should find platform game ids by chess account and in list`() {
        val user = appUserRepository.save(AppUser(email = "test@example.com"))
        val account = chessAccountRepository.save(ChessAccount(platform = "CHESS_COM", username = "testuser"))

        val game1 =
            Game(
                chessAccount = account,
                platformGameId = "url1",
                pgn = "pgn1",
                timeControl = "blitz",
                playedAt = Instant.now(),
                result = "win",
                whiteUsername = "testuser",
                blackUsername = "opponent1",
            )
        val game2 =
            Game(
                chessAccount = account,
                platformGameId = "url2",
                pgn = "pgn2",
                timeControl = "rapid",
                playedAt = Instant.now(),
                result = "loss",
                whiteUsername = "opponent2",
                blackUsername = "testuser",
            )
        gameRepository.saveAll(listOf(game1, game2))

        val existingIds =
            gameRepository.findPlatformGameIdsByChessAccountAndPlatformGameIdIn(
                account,
                listOf("url1", "url3", "url2"),
            )

        assertEquals(2, existingIds.size)
        assertTrue(existingIds.contains("url1"))
        assertTrue(existingIds.contains("url2"))
    }

    @Test
    fun `a speed is filtered before paging, whatever the stored case`() {
        val account = chessAccountRepository.save(ChessAccount(platform = "CHESS_COM", username = "speeds"))
        val start = Instant.parse("2026-01-01T00:00:00Z")
        val classes = listOf("standard", "Rapid", "rapid", "bullet", "bullet", "bullet", null)
        gameRepository.saveAll(
            classes.mapIndexed { age, timeClass ->
                Game(
                    chessAccount = account,
                    platformGameId = "speed$age",
                    pgn = "pgn",
                    timeControl = timeClass,
                    // Later entries are newer: every bullet game comes before the first rapid one.
                    playedAt = start.plusSeconds(age.toLong()),
                )
            },
        )
        val newestFirst = PageRequest.of(0, 2, Sort.by(Sort.Direction.DESC, "playedAt"))

        val rapid = gameRepository.findByTimeClasses(account, listOf("RAPID"), newestFirst)
        val classical = gameRepository.findByTimeClasses(account, listOf("CLASSICAL", "STANDARD"), newestFirst)

        assertEquals(listOf("speed2", "speed1"), rapid.content.map { it.platformGameId })
        assertEquals(2, rapid.totalElements)
        assertEquals(listOf("speed0"), classical.content.map { it.platformGameId })
    }
}
