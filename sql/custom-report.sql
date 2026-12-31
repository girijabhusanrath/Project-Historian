-- Run once in the PostgreSQL/TimescaleDB historian database.
-- This stores private saved custom reports for their creating administrator.

CREATE TABLE custom_report (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    report_name TEXT NOT NULL,
    owner_user_name VARCHAR(100) NOT NULL,
    plant_id BIGINT NOT NULL REFERENCES plant(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    visibility VARCHAR(20) NOT NULL DEFAULT 'private'
        CHECK (visibility IN ('private', 'shared_admin')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    definition_version INTEGER NOT NULL DEFAULT 1 CHECK (definition_version > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ck_custom_report_name CHECK (LENGTH(BTRIM(report_name)) > 0)
);

CREATE UNIQUE INDEX uq_custom_report_owner_name_ci
ON custom_report (owner_user_name, LOWER(report_name));

CREATE INDEX idx_custom_report_owner_active
ON custom_report (owner_user_name, is_active, updated_at DESC);


CREATE TABLE custom_report_parameter (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    custom_report_id BIGINT NOT NULL
        REFERENCES custom_report(id) ON UPDATE CASCADE ON DELETE CASCADE,
    sequence_no INTEGER NOT NULL CHECK (sequence_no > 0),
    device_node_id BIGINT NOT NULL
        REFERENCES device_node(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    export_column_name TEXT NOT NULL CHECK (LENGTH(BTRIM(export_column_name)) > 0),
    sample_interval TEXT NOT NULL DEFAULT 'raw'
        CHECK (
            sample_interval = 'raw'
            OR sample_interval = 'whole range'
            OR sample_interval ~ '^[1-9][0-9]{0,5} (second|seconds|minute|minutes|hour|hours|day|days|month|months)$'
        ),
    aggregation_operation VARCHAR(30) NOT NULL DEFAULT 'sum'
        CONSTRAINT ck_custom_report_parameter_aggregation CHECK (
            aggregation_operation IN ('none', 'sum', 'average', 'latest', 'oldest', 'minimum', 'maximum', 'variance', 'standardDeviation', 'count', 'derivative', 'difference')
        ),
    comparison_operator VARCHAR(10) NOT NULL DEFAULT 'none'
        CHECK (comparison_operator IN ('none', 'lt', 'lte', 'eq', 'gte', 'gt')),
    comparison_value DOUBLE PRECISION NULL,
    arithmetic_operator VARCHAR(15) NOT NULL DEFAULT 'none'
        CHECK (arithmetic_operator IN ('none', 'add', 'subtract', 'multiply', 'divide')),
    operand_kind VARCHAR(15) NOT NULL DEFAULT 'none'
        CHECK (operand_kind IN ('none', 'constant', 'parameter')),
    operand_constant DOUBLE PRECISION NULL,
    operand_parameter_id BIGINT NULL
        REFERENCES custom_report_parameter(id) ON UPDATE CASCADE ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_custom_report_parameter_position UNIQUE (custom_report_id, sequence_no),
    CONSTRAINT ck_custom_report_parameter_comparison CHECK (
        (comparison_operator = 'none' AND comparison_value IS NULL)
        OR (comparison_operator <> 'none' AND comparison_value IS NOT NULL AND aggregation_operation = 'count')
    ),
    CONSTRAINT ck_custom_report_parameter_operand CHECK (
        (arithmetic_operator = 'none' AND operand_kind = 'none' AND operand_constant IS NULL AND operand_parameter_id IS NULL)
        OR (arithmetic_operator <> 'none' AND operand_kind = 'constant' AND operand_constant IS NOT NULL AND operand_parameter_id IS NULL)
        OR (arithmetic_operator <> 'none' AND operand_kind = 'parameter' AND operand_constant IS NULL AND operand_parameter_id IS NOT NULL)
    )
);

CREATE UNIQUE INDEX uq_custom_report_parameter_export_name_ci
ON custom_report_parameter (custom_report_id, LOWER(export_column_name));

CREATE INDEX idx_custom_report_parameter_report_sequence
ON custom_report_parameter (custom_report_id, sequence_no);


CREATE OR REPLACE FUNCTION set_custom_report_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_custom_report_updated_at
BEFORE UPDATE ON custom_report
FOR EACH ROW EXECUTE FUNCTION set_custom_report_updated_at();

CREATE TRIGGER trg_custom_report_parameter_updated_at
BEFORE UPDATE ON custom_report_parameter
FOR EACH ROW EXECUTE FUNCTION set_custom_report_updated_at();
