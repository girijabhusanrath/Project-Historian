# Central Historian Architecture

This repository contains three independently started JavaScript ES-module applications:

- `@historian/telemetry-service`: HTTP ingestion, Kafka producer/consumer, historian writes, alerts and live state.
- `@historian/application-api`: authentication, authorization, historical queries, alerts, reports and exports.
- `@historian/web`: React/Vite user interface.

Database schema creation and infrastructure provisioning are intentionally excluded. The applications require pre-created PostgreSQL/TimescaleDB, MySQL, Kafka and Redis services.

## Required infrastructure names

- Kafka topic: `historian.telemetry.v1`, 12 partitions, keyed by plant name.
- Kafka dead-letter topic: `historian.telemetry.dlq.v1`.
- Kafka consumer group: `historian-telemetry-writer-v1`.
- PostgreSQL display/session timezone: `Asia/Kolkata`.
- Required unique historian index: `(device_node_id, time)`.
- Required unique alert index: `(device_node_id, time, alert_level)`.

## Time handling

Unix epoch seconds are converted to a UTC instant and stored in `TIMESTAMPTZ`. Display and query boundaries use `Asia/Kolkata`; event instants are never shifted.

## Edge ingestion boundary

Telemetry ingestion is deliberately unauthenticated and is exposed through one dynamic plant route:

```text
POST /api/v1/ingest/bf1
```

The submitted JSON must contain exactly one plant, and that plant name must normalize to the route slug (`BF-1`, `bf1`, and `BF1` match). Keep Telemetry Service bound to loopback or behind network controls that allow only the edge-service source; application authentication remains mandatory for every user-facing API and WebSocket route.
