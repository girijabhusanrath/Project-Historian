# Reporting platform v2

This is the replacement reporting architecture. The old `apps/report-scheduler` and `apps/report-worker` remain in place as the rollback implementation until the new platform is migrated and accepted.

## Runtime roles

- `registry`: scans JSON report definitions, validates template files, versions valid configurations, and retains the active version when a changed file is invalid. Reconciliation runs every 20 minutes by default.
- `scheduler`: calculates complete time windows from each persisted anchor and stores report executions plus outbox requests transactionally. Late starts catch up in bounded batches without shifting the anchor.
- `node-monitor`: consumes readings written to the transactional outbox by the telemetry persistence path, detects changes, and reconciles late timestamps chronologically.
- `outbox`: publishes committed report, mail, and node-reading events to Kafka.
- `worker`: queries `opc_node_data`, performs aggregation/calculation, writes JSON workbooks or template-based workbooks, and tracks artifact state.
- `mail`: sends generated workbooks with allowlisted recipients and retry state.
- `api`: exposes health, report registry, and recent execution status.
- `cleanup`: removes expired workbook artifacts while retaining execution history.

The JSON workbook writer covers merged cells, cell styles, row heights, column widths, frozen panes, formulas, tables, conditional formatting, images stored under `REPORT_TEMPLATE_DIRECTORY`, print settings, and charts. Chart types currently exposed by the schema are line, bar, column, area, pie, doughnut, scatter, and radar. The template writer edits the selected cells and adds configured charts while preserving template features supported by the pinned XLSX library; Excel-specific template round-tripping still needs acceptance testing before cutover.

## Deployment sequence

1. Configure the workspace environment using `reporting-platform.env.example` as a starting point. Keep real SMTP credentials in the deployment secret store.
2. Apply `sql/reporting-platform.sql` to the same PostgreSQL/TimescaleDB database used by the historian. The telemetry service now writes report-trigger outbox rows in its existing reading transaction, so deploy this DDL before deploying the updated telemetry service.
3. Create `config/automated-reports`, `config/report-templates`, and `generated-reports` (the registry creates these directories on startup) and place validated v1 report JSON files and referenced templates there.
4. Create the active Kafka topics in the table below with the deployment's standard retention and replication settings. The two DLQ constants are reserved and are not needed for this version.
5. Start the registry, scheduler, node monitor, outbox publisher, report worker, mail worker, and cleanup as separate processes. Start the API if its read endpoints are needed.

Root scripts are named `start:report-registry`, `start:report-scheduler-v2`, `start:report-node-monitor`, `start:report-outbox`, `start:report-engine-worker`, `start:report-mail-worker`, `start:report-cleanup`, and `start:report-platform-api`.

## Kafka topics

Kafka auto-topic creation is disabled. Create the active topics before starting the outbox publisher. Messages are published from the PostgreSQL outbox after the corresponding database transaction commits. The publisher marks an outbox row published only after Kafka acknowledges it. A crash between Kafka acknowledgement and the database update can publish the event again, so consumers use the run or delivery state in PostgreSQL to suppress duplicate work. This is at-least-once delivery, not exactly-once delivery.

| Topic | Producer | Consumer | Key | Payload purpose |
| --- | --- | --- | --- | --- |
| `historian.report.requested.v1` | Time scheduler, node monitor, report retry path | Report worker | `runId` | Requests generation for a persisted report execution. Payload includes `eventId`, `runId`, and `reportId`. |
| `historian.report.generated.v1` | Report worker after generated state and any queued email delivery are recorded | No consumer is wired yet | `runId` | Announces a generated artifact; payload includes `eventId`, `runId`, and `fileName`. |
| `historian.report.failed.v1` | Report worker after final generation failure | No consumer is wired yet | `runId` | Announces a final report failure; payload includes `eventId`, `runId`, `reportId`, and error text. If configured, a separate `MAIL_REQUESTED` event also sends the failure alert. |
| `historian.mail.requested.v1` | Report worker after generation, failure notification path, mail retry path | Mail worker | `deliveryId` | Requests an email delivery. Payload includes `deliveryId` and `runId`; failure alerts also set `failureAlert: true`. |
| `historian.mail.sent.v1` | Mail worker after SMTP success is recorded | No consumer is wired yet | `deliveryId` | Announces successful delivery; payload includes `eventId`, `deliveryId`, and `runId`. |
| `historian.mail.failed.v1` | Mail worker after final delivery failure or an uncertain interrupted send | No consumer is wired yet | `deliveryId` | Announces a failed or uncertain delivery; payload includes `eventId`, `deliveryId`, `runId`, and error text. |
| `historian.node.readings.persisted.v1` | Updated telemetry persistence path, only for a node used as an enabled node-change trigger | Node monitor | Numeric `deviceNodeId` | Carries the persisted event time and typed values (`vNum`, `vBool`, `vString`) so the monitor can compare readings and reconcile late timestamps. |

`historian.report.dlq.v1` and `historian.mail.dlq.v1` are reserved constants only. No dead-letter publisher or consumer is implemented yet, so they are not required for this version's startup. Report and mail failures are recorded in PostgreSQL and the failure topics above are published for future integrations.

The consumer groups are `${KAFKA_GROUP_PREFIX}-worker`, `${KAFKA_GROUP_PREFIX}-mail`, and `${KAFKA_GROUP_PREFIX}-node-monitor`. The three consumers use separate groups so each service receives its own copy of the relevant stream. They start from the earliest retained offset when a group has no committed offset; database execution, delivery, and trigger checkpoints make replay safe. Keep the node-reading topic's retention longer than the maximum node-monitor outage you intend to recover from.

Use the same replication, access control, and retention policy standards as the rest of the historian deployment. In particular, retain node-reading events long enough for the node-monitor consumer to recover from its maximum planned outage; the monitor stores checkpoints in PostgreSQL, and older replayed events are checked against those checkpoints. Keep request topics long enough to cover consumer recovery and operational investigation. Kafka keys preserve per-key partition ordering; report requests are keyed by run and node readings by numeric node ID.

## Offline workbook smoke check

Run `npm run smoke:workbook --workspace=@historian/reporting-platform` to validate the sample JSON configuration, generate an `.xlsx` using fabricated metric data, reopen it, and check the period metadata and metric cells. It uses no database, Kafka broker, or SMTP server. The generated file remains at `apps/reporting-platform/examples/generated-pump-flow-report.xlsx` so it can be opened after the smoke check. This checks the JSON workbook path only; it does not validate SQL aggregation, node-change scheduling, template round-tripping, Kafka delivery, or email behavior.

`POSTGRES_URL` currently selects the historian database directly. `dataSource.connectionRef` is validated and versioned for explicit configuration, but named connection routing is not wired yet; only the historian TimescaleDB connection is available in this first implementation.

`examples/hourly-json-report.json` shows the v1 JSON workbook definition. Copy it to the configured report directory and replace its example numeric `deviceNodeId` with a real `device_node.id` before enabling it.

No database migration is run automatically by the applications. Keep the old scheduler and worker deployed until configuration migration, acceptance, and operational cutover are complete.
