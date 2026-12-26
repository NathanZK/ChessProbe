package com.chessprobe.desktop

import com.chessprobe.service.GameParserService
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import org.springframework.jdbc.core.JdbcTemplate
import org.sqlite.SQLiteConfig
import java.nio.file.Path
import java.security.MessageDigest
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** [OneRowPerPositionMigration] on a database left by version 2, with positions stored under the old rule. */
class OneRowPerPositionMigrationTest {
    @TempDir
    lateinit var temp: Path

    private val source by lazy { SqliteConnectionSource(temp.resolve("chessprobe.db").toString(), SQLiteConfig()) }
    private val db by lazy { JdbcTemplate(source) }

    private fun migrate(target: String) {
        val flyway =
            Flyway
                .configure()
                .dataSource(source)
                .locations(SqliteSettings.MIGRATION_LOCATION)
                .javaMigrations(OneRowPerPositionMigration())
                .target(target)
        DesktopMigration(temp.resolve("chessprobe.db"), temp.resolve("backups")).migrate(flyway.load())
    }

    private fun id(n: Int) = "00000000-0000-4000-8000-%012d".format(n)

    /** How positions were identified before version 3: the first four FEN fields as written. */
    private fun oldHash(fen: String) =
        MessageDigest
            .getInstance("SHA-256")
            .digest(
                fen
                    .split(" ")
                    .take(4)
                    .joinToString(" ")
                    .toByteArray(),
            ).joinToString("") { "%02x".format(it) }

    private fun position(
        n: Int,
        fen: String,
        move: String,
        mate: Int?,
    ) {
        db.update("INSERT INTO position (id, hash, fen) VALUES (?, ?, ?)", id(n), oldHash(fen), fen)
        db.update(
            "INSERT INTO game (id, chess_account_id, platform_game_id, pgn) VALUES (?, ?, ?, '')",
            id(n + 10),
            id(1),
            "g$n",
        )
        db.update(
            "INSERT INTO position_occurrence (game_id, position_id, chess_account_id, ply_number, move_played, player_color) " +
                "VALUES (?, ?, ?, 7, ?, 'WHITE')",
            id(n + 10),
            id(n),
            id(1),
            move,
        )
        db.update(
            "INSERT INTO user_position_stats (chess_account_id, position_id, player_color, times_reached) VALUES (?, ?, 'WHITE', ?)",
            id(1),
            id(n),
            n,
        )
        db.update(
            "INSERT INTO engine_analysis (id, position_id, depth, best_move, best_move_eval_mate) VALUES (?, ?, 16, 'Nc3', ?)",
            id(n + 20),
            id(n),
            mate,
        )
        db.update(
            "INSERT INTO engine_move_evaluation (engine_analysis_id, move, eval_cp, eval_loss_from_best) VALUES (?, ?, 1200, 8.0)",
            id(n + 20),
            move,
        )
        db.update(
            "INSERT INTO position_continuation_artifact (position_id, config_hash, status, best_eval_mate) VALUES (?, 'c', 'COMPLETED', ?)",
            id(n),
            mate,
        )
        db.update(
            "INSERT INTO position_move_verdict (position_id, config_hash, move, status, eval_cp, eval_loss) " +
                "VALUES (?, 'c', ?, 'EVALUATED', 1200, 8.0)",
            id(n),
            move,
        )
        db.update("INSERT INTO position_cluster_assignment VALUES (?, ?, ?, 'ASSIGNED', NULL, 1)", id(2), id(n), id(3))
    }

    private fun number(sql: String): Double = db.queryForObject(sql, Double::class.java)!!

    @BeforeEach
    fun seed() {
        migrate("2")
        db.update("INSERT INTO chess_account (id, platform, username) VALUES (?, 'CHESS_COM', 'someone')", id(1))
        db.update(
            "INSERT INTO position_cluster_snapshot (id, account_id, snapshot_version, status, top_k, floor_threshold, top1_threshold, " +
                "resolution, centroid_threshold) VALUES (?, ?, 1, 'ACTIVE', 1, 0, 0, 1, 0)",
            id(2),
            id(1),
        )
        db.update(
            "INSERT INTO position_cluster (id, snapshot_id, cluster_index, size, centroid_vector) VALUES (?, ?, 0, 4, '{}')",
            id(3),
            id(2),
        )
        db.update("INSERT INTO account_analysis (chess_account_id, queued_position_ids) VALUES (?, ?)", id(1), id(5))
    }

    @Test
    fun `two rows of one board become one that holds the games, answers and practice of both`() {
        position(4, "$BOARD - 0 3", "cxd5", mate = null)
        position(5, "$BOARD d6 0 3", "Nf3", mate = null)
        db.update(
            "INSERT INTO puzzle_scheduling_event (chess_account_id, position_id, player_color, event_type) VALUES (?, ?, 'WHITE', 'SOLVED')",
            id(1),
            id(5),
        )
        db.update(
            "INSERT INTO training_attempt (id, puzzle_id, position_hash, player_color, solved, mode, outcome) " +
                "VALUES (?, ?, ?, 'WHITE', 1, 'OFF', 'SUBMITTED')",
            id(9),
            id(5),
            oldHash("$BOARD d6 0 3"),
        )

        migrate("3")

        val kept = GameParserService.generateHash("$BOARD - 0 3")
        assertEquals(listOf(kept), db.queryForList("SELECT hash FROM position", String::class.java))
        assertEquals(2.0, number("SELECT count(*) FROM position_occurrence WHERE position_id = '${id(4)}'"))
        assertEquals(9.0, number("SELECT times_reached FROM user_position_stats"))
        assertEquals(listOf("Nf3", "cxd5"), db.queryForList("SELECT move FROM engine_move_evaluation ORDER BY move", String::class.java))
        assertEquals(listOf("Nf3", "cxd5"), db.queryForList("SELECT move FROM position_move_verdict ORDER BY move", String::class.java))
        assertEquals(1.0, number("SELECT count(*) FROM engine_analysis"))
        assertEquals(3.0, number("SELECT size FROM position_cluster"))
        assertEquals(1.0, number("SELECT count(*) FROM puzzle_scheduling_event WHERE position_id = '${id(4)}'"))
        assertEquals(kept, db.queryForObject("SELECT position_hash FROM training_attempt", String::class.java))
        assertEquals(id(4), db.queryForObject("SELECT queued_position_ids FROM account_analysis", String::class.java))
        assertTrue(db.queryForList("PRAGMA foreign_key_check").isEmpty())
    }

    @Test
    fun `a position stored only with the unusable square is found again, and one with a real capture is left alone`() {
        val capture = "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3"
        position(4, "$BOARD d6 0 3", "Nf3", mate = null)
        position(5, capture, "exd6", mate = null)

        migrate("3")

        val hashes = db.queryForList("SELECT hash FROM position ORDER BY id", String::class.java)
        assertEquals(listOf(GameParserService.generateHash("$BOARD - 0 9"), oldHash(capture)), hashes)
    }

    @Test
    fun `the cluster, the finished line and the judged move survive when only the row that goes has them`() {
        position(4, "$BOARD - 0 3", "cxd5", mate = null)
        position(5, "$BOARD d6 0 3", "Nf3", mate = null)
        db.update("UPDATE position_cluster_assignment SET cluster_id = NULL, assignment_status = 'ISOLATE' WHERE position_id = ?", id(4))
        db.update("UPDATE position_continuation_artifact SET status = 'FAILED' WHERE position_id = ?", id(4))
        db.update("UPDATE position_move_verdict SET move = 'Nf3', status = 'FAILED', eval_loss = NULL WHERE position_id = ?", id(4))

        migrate("3")

        assertEquals(id(3), db.queryForObject("SELECT cluster_id FROM position_cluster_assignment", String::class.java))
        assertEquals(4.0, number("SELECT size FROM position_cluster"))
        assertEquals("COMPLETED", db.queryForObject("SELECT status FROM position_continuation_artifact", String::class.java))
        assertEquals("EVALUATED", db.queryForObject("SELECT status FROM position_move_verdict", String::class.java))
    }

    @Test
    fun `a move that still wins easily gets the new loss, also when its row is merged away, and others keep theirs`() {
        position(4, "$BOARD - 0 3", "cxd5", mate = null)
        position(5, "$BOARD d6 0 3", "Nf3", mate = 2)
        position(6, "8/8/p1R5/2Pr1k2/7B/5PP1/P3PK1P/1R6 w - - 0 1", "Rbb6", mate = 2)
        db.update("UPDATE engine_move_evaluation SET eval_cp = 900 WHERE engine_analysis_id = ?", id(26))
        db.update("UPDATE position_move_verdict SET eval_cp = 900 WHERE position_id = ?", id(6))

        migrate("3")

        val losses = mapOf("Nf3" to 0.5, "cxd5" to 0.5, "Rbb6" to 8.0)
        losses.forEach { (move, loss) ->
            assertEquals(loss, number("SELECT eval_loss_from_best FROM engine_move_evaluation WHERE move = '$move'"), move)
            assertEquals(loss, number("SELECT eval_loss FROM position_move_verdict WHERE move = '$move'"), move)
        }
    }

    private companion object {
        const val BOARD = "rnbqkb1r/ppp1pppp/5n2/3p4/2PP4/8/PP2PPPP/RNBQKBNR w KQkq"
    }
}
