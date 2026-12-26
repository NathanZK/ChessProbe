package com.chessprobe.desktop

import com.chessprobe.service.GameParserService
import org.flywaydb.core.api.MigrationVersion
import org.flywaydb.core.api.migration.Context
import org.flywaydb.core.api.migration.JavaMigration
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.jdbc.datasource.SingleConnectionDataSource
import org.springframework.stereotype.Component

/**
 * Version 3: brings stored rows to the rules that new ones follow.
 *
 * - A position stored twice, because one FEN named an en-passant square no pawn can use, becomes one row that holds
 *   the games, answers and practice of both (F204). It needs the application's own hash, so it is not SQL.
 * - A move that kept +10 pawns or more costs at most 0.50, as `EvaluationLossPolicy` now says (F199).
 *
 * An attempt at a typed-in position that no game reached keeps its old hash: its FEN was never stored.
 *
 * Foreign keys are off while [DesktopMigration] runs, so rows that refer to a merged position are removed here.
 */
@Component
@Profile(DesktopEnvironmentPostProcessor.PROFILE)
class OneRowPerPositionMigration : JavaMigration {
    override fun getVersion(): MigrationVersion = MigrationVersion.fromVersion("3")

    override fun getDescription(): String = "one row per position"

    override fun getChecksum(): Int? = null

    override fun canExecuteInTransaction(): Boolean = true

    override fun migrate(context: Context) {
        val db = JdbcTemplate(SingleConnectionDataSource(context.connection, true))
        val stored =
            db.query("SELECT id, hash, fen FROM position WHERE fen LIKE '% _3 %' OR fen LIKE '% _6 %' ORDER BY created_at, id") { row, _ ->
                Triple(row.getString("id"), row.getString("hash"), GameParserService.generateHash(row.getString("fen")))
            }
        for ((id, old, new) in stored) {
            if (old == new) continue
            val same = db.queryForList("SELECT id FROM position WHERE hash = ?", String::class.java, new).firstOrNull()
            if (same == null) db.update("UPDATE position SET hash = ? WHERE id = ?", new, id) else merge(db, from = id, into = same)
            db.update("UPDATE training_attempt SET position_hash = ? WHERE position_hash = ?", new, old)
        }
        correctWinningMoves(db)
    }

    private fun merge(
        db: JdbcTemplate,
        from: String,
        into: String,
    ) {
        db.update(
            "UPDATE user_position_stats AS kept SET times_reached = times_reached + coalesce((SELECT s.times_reached " +
                "FROM user_position_stats s WHERE s.position_id = ? AND s.chess_account_id = kept.chess_account_id " +
                "AND s.player_color = kept.player_color), 0) WHERE position_id = ?",
            from,
            into,
        )
        // The played moves differ between the two, so the answers kept are those of both.
        db.update(
            "UPDATE OR IGNORE engine_move_evaluation SET engine_analysis_id = (SELECT id FROM engine_analysis WHERE position_id = ?) " +
                "WHERE engine_analysis_id = (SELECT id FROM engine_analysis WHERE position_id = ?) " +
                "AND EXISTS (SELECT 1 FROM engine_analysis WHERE position_id = ?)",
            into,
            from,
            into,
        )
        // Where only the row that goes has a cluster, a finished line or a judged move, that is the one to keep.
        db.update(
            "DELETE FROM position_cluster_assignment WHERE position_id = ? AND cluster_id IS NULL AND snapshot_id IN " +
                "(SELECT snapshot_id FROM position_cluster_assignment WHERE position_id = ? AND cluster_id IS NOT NULL)",
            into,
            from,
        )
        db.update(
            "DELETE FROM position_continuation_artifact WHERE position_id = ? AND status <> 'COMPLETED' AND config_hash IN " +
                "(SELECT config_hash FROM position_continuation_artifact WHERE position_id = ? AND status = 'COMPLETED')",
            into,
            from,
        )
        db.update(
            "DELETE FROM position_move_verdict WHERE position_id = ? AND status <> 'EVALUATED' AND (config_hash, move) IN " +
                "(SELECT config_hash, move FROM position_move_verdict WHERE position_id = ? AND status = 'EVALUATED')",
            into,
            from,
        )
        db.update(
            "UPDATE position_cluster SET size = size - 1 WHERE size > 1 AND id IN (SELECT gone.cluster_id " +
                "FROM position_cluster_assignment gone JOIN position_cluster_assignment kept " +
                "ON kept.snapshot_id = gone.snapshot_id AND kept.position_id = ? WHERE gone.position_id = ?)",
            into,
            from,
        )
        REFERRING.forEach { table ->
            db.update("UPDATE OR IGNORE $table SET position_id = ? WHERE position_id = ?", into, from)
            db.update("DELETE FROM $table WHERE position_id = ?", from)
        }
        db.update("DELETE FROM engine_move_evaluation WHERE engine_analysis_id NOT IN (SELECT id FROM engine_analysis)")
        db.update("UPDATE account_analysis SET queued_position_ids = replace(queued_position_ids, ?, ?)", from, into)
        db.update("DELETE FROM position WHERE id = ?", from)
    }

    private fun correctWinningMoves(db: JdbcTemplate) {
        db.update("UPDATE engine_move_evaluation SET eval_loss_from_best = 0.5 WHERE eval_cp >= 1000 AND eval_loss_from_best > 0.5")
        db.update("UPDATE position_move_verdict SET eval_loss = 0.5 WHERE eval_cp >= 1000 AND eval_loss > 0.5")
    }

    private companion object {
        /** Every table with a `position_id`. */
        val REFERRING =
            listOf(
                "position_occurrence",
                "engine_analysis",
                "user_position_stats",
                "puzzle_scheduling_event",
                "position_cluster_assignment",
                "position_continuation_artifact",
                "position_move_verdict",
            )
    }
}
