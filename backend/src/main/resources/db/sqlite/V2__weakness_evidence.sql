-- Weakness evidence: what db/migration/V1__baseline.sql gained. V1 here is frozen, so these are additive.
-- SQLite does not enforce VARCHAR lengths, so the longer move lines need no change.

ALTER TABLE chess_account ADD COLUMN preparation_depth INT NOT NULL DEFAULT 10
    CONSTRAINT ck_chess_account_preparation_depth CHECK (preparation_depth IN (10, 12, 14, 16, 18, 20));

ALTER TABLE position_cluster_snapshot ADD COLUMN config_hash VARCHAR(64);
ALTER TABLE position_cluster_snapshot ADD COLUMN preparation_depth INT;

ALTER TABLE position_continuation_artifact ADD COLUMN best_eval_cp INT;
ALTER TABLE position_continuation_artifact ADD COLUMN best_eval_mate INT;

CREATE TABLE position_move_verdict (
    id                  CHAR(36) PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))) CHECK (length(id) = 36 AND id = lower(id)),
    position_id         CHAR(36) NOT NULL REFERENCES position(id) ON DELETE CASCADE,
    config_hash         VARCHAR(64) NOT NULL,
    move                VARCHAR(20) NOT NULL,
    status              VARCHAR(20) NOT NULL CHECK (status IN ('EVALUATED', 'NO_VERDICT', 'FAILED')),
    eval_cp             INT,
    eval_mate           INT,
    eval_loss           DOUBLE PRECISION,
    reason              VARCHAR(30) CHECK (
        reason IS NULL OR
        reason IN ('NO_COMPARABLE_SCORE', 'ILLEGAL_MOVE', 'TIMEOUT', 'ENGINE_ERROR')
    ),
    attempts            INT NOT NULL DEFAULT 1,
    created_at          TIMESTAMP NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    updated_at          TIMESTAMP NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    CONSTRAINT ck_position_move_verdict_loss CHECK ((status = 'EVALUATED') = (eval_loss IS NOT NULL)),
    CONSTRAINT uk_position_move_verdict_move UNIQUE (position_id, config_hash, move)
);
