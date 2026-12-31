-- Apply these after creating the PostgreSQL/TimescaleDB tables supplied for this project.
-- Do not create both supplied opc_node_data indexes with the same name: PostgreSQL index names
-- must be unique within the schema. The unique index below also supports device_node_id/time reads.

CREATE UNIQUE INDEX uq_opc_node_data_device_node_time
ON opc_node_data (device_node_id, time);

-- Required because the Kafka consumer uses ON CONFLICT to make alert writes retry-safe.
CREATE UNIQUE INDEX uq_node_alert_log_device_node_time_level
ON node_alert_log (device_node_id, time, alert_level);
