-- Run manually once in the PostgreSQL/TimescaleDB historian database.
-- Static report definitions remain JSON files; these tables hold only execution/audit state.

CREATE TABLE scheduled_report_execution (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    report_id VARCHAR(100) NOT NULL,
    report_name TEXT NOT NULL,
    config_version INTEGER NOT NULL,
    config_snapshot JSONB NOT NULL,
    period_start TIMESTAMPTZ NOT NULL,
    period_end TIMESTAMPTZ NOT NULL,
    scheduled_for TIMESTAMPTZ NOT NULL,
    status VARCHAR(20) NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'EMAIL_SENDING', 'RETRY_PENDING', 'SENT', 'FAILED', 'CANCELLED')),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    next_attempt_at TIMESTAMPTZ NOT NULL,
    generated_file_path TEXT NULL,
    generated_file_name TEXT NULL,
    generated_file_size_bytes BIGINT NULL CHECK (generated_file_size_bytes IS NULL OR generated_file_size_bytes >= 0),
    mail_message_id TEXT NULL,
    recipients JSONB NULL,
    error_message TEXT NULL,
    started_at TIMESTAMPTZ NULL,
    finished_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_scheduled_report_execution_period UNIQUE (report_id, period_start, period_end),
    CONSTRAINT ck_scheduled_report_period CHECK (period_end > period_start)
);

CREATE INDEX idx_scheduled_report_execution_status_next_attempt
ON scheduled_report_execution (status, next_attempt_at);

CREATE TABLE scheduled_report_outbox (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    execution_id BIGINT NOT NULL REFERENCES scheduled_report_execution(id) ON DELETE CASCADE,
    attempt_number INTEGER NOT NULL CHECK (attempt_number >= 0),
    available_at TIMESTAMPTZ NOT NULL,
    status VARCHAR(20) NOT NULL CHECK (status IN ('PENDING', 'PUBLISHED')),
    published_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_scheduled_report_outbox_attempt UNIQUE (execution_id, attempt_number)
);

CREATE INDEX idx_scheduled_report_outbox_pending
ON scheduled_report_outbox (status, available_at);
