-- Reporting-platform state. Run once against the historian PostgreSQL/TimescaleDB database.
-- Historian measurements remain in the existing plant/device/node tables.
CREATE SCHEMA IF NOT EXISTS reporting;

CREATE TABLE IF NOT EXISTS reporting.report_definition (
    report_id TEXT PRIMARY KEY,
    report_name TEXT NOT NULL,
    config_file_path TEXT NOT NULL,
    generation_model TEXT NOT NULL CHECK (generation_model IN ('JSON_WORKBOOK', 'EXCEL_TEMPLATE')),
    trigger_type TEXT NOT NULL CHECK (trigger_type IN ('TIME_INTERVAL', 'NODE_CHANGE')),
    active_config_version INTEGER,
    active_config_hash TEXT,
    active_template_hash TEXT,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    validation_status TEXT NOT NULL CHECK (validation_status IN ('ACTIVE', 'INVALID', 'DISABLED', 'DELETED')),
    last_validated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reporting.report_config_version (
    report_id TEXT NOT NULL REFERENCES reporting.report_definition(report_id) ON DELETE CASCADE,
    config_version INTEGER NOT NULL CHECK (config_version > 0),
    config_json JSONB NOT NULL,
    config_hash TEXT NOT NULL,
    template_path TEXT,
    template_hash TEXT,
    validation_status TEXT NOT NULL CHECK (validation_status IN ('VALID', 'INVALID')),
    validation_errors JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    activated_at TIMESTAMPTZ,
    PRIMARY KEY (report_id, config_version)
);

ALTER TABLE reporting.report_definition
    DROP CONSTRAINT IF EXISTS fk_report_definition_active_version;
ALTER TABLE reporting.report_definition
    ADD CONSTRAINT fk_report_definition_active_version
    FOREIGN KEY (report_id, active_config_version)
    REFERENCES reporting.report_config_version(report_id, config_version)
    DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE IF NOT EXISTS reporting.report_validation_log (
    validation_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    report_id TEXT,
    discovered_file_path TEXT NOT NULL,
    file_hash TEXT,
    validation_status TEXT NOT NULL CHECK (validation_status IN ('VALID', 'INVALID', 'WARNING')),
    errors JSONB NOT NULL DEFAULT '[]'::jsonb,
    warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
    validated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_report_validation_log_report_time
    ON reporting.report_validation_log (report_id, validated_at DESC);

CREATE TABLE IF NOT EXISTS reporting.report_schedule_state (
    report_id TEXT PRIMARY KEY REFERENCES reporting.report_definition(report_id) ON DELETE CASCADE,
    anchor_start TIMESTAMPTZ NOT NULL,
    cycle_number BIGINT NOT NULL DEFAULT 0 CHECK (cycle_number >= 0),
    next_start_time TIMESTAMPTZ NOT NULL,
    next_end_time_exclusive TIMESTAMPTZ NOT NULL,
    last_execution_id UUID,
    schedule_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (schedule_status IN ('ACTIVE', 'PAUSED', 'COMPLETE')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (next_end_time_exclusive > next_start_time)
);

CREATE TABLE IF NOT EXISTS reporting.report_trigger_checkpoint (
    report_id TEXT NOT NULL REFERENCES reporting.report_definition(report_id) ON DELETE CASCADE,
    trigger_node_id BIGINT NOT NULL REFERENCES device_node(id) ON DELETE RESTRICT,
    baseline_timestamp TIMESTAMPTZ,
    baseline_value JSONB,
    last_observed_timestamp TIMESTAMPTZ,
    last_observed_value JSONB,
    last_processed_timestamp TIMESTAMPTZ,
    last_processed_value JSONB,
    timeline_revision BIGINT NOT NULL DEFAULT 0 CHECK (timeline_revision >= 0),
    dirty_from TIMESTAMPTZ,
    reconciliation_status TEXT NOT NULL DEFAULT 'READY'
        CHECK (reconciliation_status IN ('READY', 'DIRTY', 'RECONCILING', 'FAILED')),
    last_error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (report_id, trigger_node_id)
);

CREATE INDEX IF NOT EXISTS ix_report_trigger_checkpoint_status
    ON reporting.report_trigger_checkpoint (reconciliation_status, updated_at);

CREATE TABLE IF NOT EXISTS reporting.report_trigger_event (
    trigger_event_id UUID PRIMARY KEY,
    report_id TEXT NOT NULL REFERENCES reporting.report_definition(report_id) ON DELETE CASCADE,
    trigger_node_id BIGINT NOT NULL REFERENCES device_node(id) ON DELETE RESTRICT,
    observed_at TIMESTAMPTZ NOT NULL,
    previous_observed_at TIMESTAMPTZ NOT NULL,
    previous_value JSONB,
    current_value JSONB,
    event_key TEXT NOT NULL UNIQUE,
    timeline_revision BIGINT NOT NULL CHECK (timeline_revision >= 0),
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'ACTIVE', 'SUPERSEDED', 'FAILED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (observed_at > previous_observed_at)
);

CREATE INDEX IF NOT EXISTS ix_report_trigger_event_timeline
    ON reporting.report_trigger_event (report_id, trigger_node_id, observed_at);

CREATE TABLE IF NOT EXISTS reporting.report_execution (
    run_id UUID PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    report_id TEXT NOT NULL REFERENCES reporting.report_definition(report_id) ON DELETE RESTRICT,
    config_version INTEGER NOT NULL,
    config_hash TEXT NOT NULL,
    template_hash TEXT,
    trigger_type TEXT NOT NULL CHECK (trigger_type IN ('TIME_INTERVAL', 'NODE_CHANGE', 'MANUAL', 'CORRECTION')),
    trigger_detail JSONB NOT NULL DEFAULT '{}'::jsonb,
    trigger_event_id UUID REFERENCES reporting.report_trigger_event(trigger_event_id) ON DELETE RESTRICT,
    corrects_run_id UUID REFERENCES reporting.report_execution(run_id) ON DELETE RESTRICT,
    timeline_revision BIGINT,
    config_snapshot JSONB NOT NULL,
    period_start TIMESTAMPTZ NOT NULL,
    period_end_exclusive TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL CHECK (status IN (
        'QUEUED', 'RUNNING', 'GENERATED', 'RETRY_PENDING', 'SUPERSEDED',
        'FAILED', 'CANCELLED'
    )),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lease_expires_at TIMESTAMPTZ,
    file_path TEXT,
    file_name TEXT,
    file_size_bytes BIGINT CHECK (file_size_bytes IS NULL OR file_size_bytes >= 0),
    error_message TEXT,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (period_end_exclusive > period_start),
    FOREIGN KEY (report_id, config_version)
        REFERENCES reporting.report_config_version(report_id, config_version)
        ON DELETE RESTRICT
);

ALTER TABLE reporting.report_schedule_state
    DROP CONSTRAINT IF EXISTS fk_report_schedule_last_execution;
ALTER TABLE reporting.report_schedule_state
    ADD CONSTRAINT fk_report_schedule_last_execution
    FOREIGN KEY (last_execution_id)
    REFERENCES reporting.report_execution(run_id)
    DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX IF NOT EXISTS ix_report_execution_status_due
    ON reporting.report_execution (status, next_attempt_at, requested_at);
CREATE INDEX IF NOT EXISTS ix_report_execution_report_period
    ON reporting.report_execution (report_id, period_start DESC, period_end_exclusive DESC);
CREATE INDEX IF NOT EXISTS ix_report_execution_trigger_event
    ON reporting.report_execution (trigger_event_id, timeline_revision);

CREATE TABLE IF NOT EXISTS reporting.report_delivery (
    delivery_id UUID PRIMARY KEY,
    run_id UUID NOT NULL REFERENCES reporting.report_execution(run_id) ON DELETE RESTRICT,
    delivery_kind TEXT NOT NULL DEFAULT 'REPORT' CHECK (delivery_kind IN ('REPORT', 'FAILURE_ALERT')),
    recipients JSONB NOT NULL,
    status TEXT NOT NULL CHECK (status IN (
        'QUEUED', 'SENDING', 'RETRY_PENDING', 'SENT', 'FAILED', 'CANCELLED', 'SUPERSEDED'
    )),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_attempt_at TIMESTAMPTZ,
    sent_at TIMESTAMPTZ,
    message_id TEXT,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_report_delivery_status_due
    ON reporting.report_delivery (status, next_attempt_at, created_at);
CREATE INDEX IF NOT EXISTS ix_report_delivery_run
    ON reporting.report_delivery (run_id, created_at);

CREATE TABLE IF NOT EXISTS reporting.report_outbox (
    event_id UUID PRIMARY KEY,
    event_type TEXT NOT NULL CHECK (event_type IN (
        'REPORT_REQUESTED', 'REPORT_GENERATED', 'REPORT_FAILED',
        'MAIL_REQUESTED', 'MAIL_SENT', 'MAIL_FAILED', 'NODE_READING_PERSISTED'
    )),
    aggregate_id TEXT NOT NULL,
    payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PUBLISHED')),
    available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    publish_attempts INTEGER NOT NULL DEFAULT 0 CHECK (publish_attempts >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS ix_report_outbox_pending
    ON reporting.report_outbox (available_at, created_at)
    WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS ix_report_outbox_aggregate
    ON reporting.report_outbox (aggregate_id, created_at);

CREATE TABLE IF NOT EXISTS reporting.telemetry_duplicate_conflict (
    conflict_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device_node_id BIGINT NOT NULL REFERENCES device_node(id) ON DELETE RESTRICT,
    observed_at TIMESTAMPTZ NOT NULL,
    persisted_value JSONB NOT NULL,
    rejected_value JSONB NOT NULL,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    occurrences BIGINT NOT NULL DEFAULT 1 CHECK (occurrences > 0),
    UNIQUE (device_node_id, observed_at, rejected_value)
);

CREATE INDEX IF NOT EXISTS ix_telemetry_duplicate_conflict_time
    ON reporting.telemetry_duplicate_conflict (observed_at DESC, device_node_id);
