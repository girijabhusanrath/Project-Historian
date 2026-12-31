-- Apply this only when the older custom-report.sql was already applied.
-- It removes the old one-source-parameter-per-report restriction so a report
-- can contain several operations for the same device_node.

ALTER TABLE custom_report_parameter
    DROP CONSTRAINT IF EXISTS uq_custom_report_parameter_node;

DROP INDEX IF EXISTS uq_custom_report_parameter_node;

-- Add N/A (raw value) as a permitted data operation. Re-running this migration
-- is safe if the multiple-operation change was applied earlier.
ALTER TABLE custom_report_parameter
    DROP CONSTRAINT IF EXISTS custom_report_parameter_aggregation_operation_check;

ALTER TABLE custom_report_parameter
    DROP CONSTRAINT IF EXISTS ck_custom_report_parameter_aggregation;

ALTER TABLE custom_report_parameter
    ADD CONSTRAINT ck_custom_report_parameter_aggregation CHECK (
        aggregation_operation IN (
            'none', 'sum', 'average', 'latest', 'oldest', 'minimum', 'maximum',
            'variance', 'standardDeviation', 'count', 'derivative', 'difference'
        )
    );
