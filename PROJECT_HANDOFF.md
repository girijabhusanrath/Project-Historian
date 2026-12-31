# Central Historian handoff

This file carries the project context needed to continue work on another computer or in another assistant. It is a practical summary, not a replacement for the original conversation export.

## Project summary

Central Historian is a JavaScript ES-module monorepo for collecting and viewing industrial plant telemetry. The main applications are:

- `apps/telemetry-service`: unauthenticated plant-specific edge ingestion endpoint, Kafka producer and batch consumer, TimescaleDB persistence, alert processing, Redis live state, and WebSocket updates.
- `apps/application-api`: authentication and authorization, plant/device metadata, historian queries, alerts, saved custom reports, and data exports.
- `apps/web`: React/Vite dashboard for live plants and devices, detailed plant view, trends, alerts, and reports.
- `apps/report-scheduler` and `apps/report-worker`: backend scheduled report dispatch and generation, configured by JSON and environment variables.
- `packages/shared`: shared JavaScript definitions and helpers.

The services run as separate Node.js processes. The application code does not provision the PostgreSQL schema, Kafka cluster/topics, or Redis server; those are provisioned by the project owner.

## Main data flow

1. An edge service posts JSON to a plant route such as `POST /api/v1/ingest/bf1`. Ingestion intentionally has no API authentication at this stage.
2. The telemetry service validates and publishes accepted payloads to Kafka (`historian.telemetry.v1`). The dead-letter topic is `historian.telemetry.dlq.v1`.
3. The telemetry consumer resolves incoming node identifiers to configured PostgreSQL device-node records, batches valid rows into TimescaleDB, updates alert state, and updates Redis live state for dashboard/WebSocket delivery. Non-recoverable mapping or payload errors are routed to the DLQ.
4. The application API serves authorized frontend queries and exports. The web app reads live state and historical data through the APIs.
5. The independent report scheduler and worker read configured report definitions, generate Excel output, track schedule/job state in PostgreSQL, and send mail through Microsoft 365 SMTP.

Refer to `docs/architecture.md`, `docs/kafka-setup.md`, `docs/redis-setup.md`, and `docs/scheduled-reports.md` for operational details.

## Important decisions and requirements

- Store event times as absolute instants in PostgreSQL `TIMESTAMPTZ`; display them in `Asia/Kolkata`. Do not shift the event instant when converting a Unix timestamp.
- Kafka delivery is at least once. Duplicate inserts are prevented by the owner-created unique index on `(device_node_id, time)`; incoming events should not duplicate a node/timestamp pair.
- Telemetry persistence should use batch inserts.
- Alert logs are recorded for breached readings. A subsequent normal numeric reading resolves that node's currently active alert(s).
- Compression is configured after seven days. Historical deletion is manual.
- Historical chart labels can be toggled; each parameter has an independent scale option, and chart zoom controls are available.
- Custom report access is admin-only. Export permission still governs whether an admin can download. Saved report definitions can be reused. Report aggregation happens per parameter over the selected period, then the arithmetic operation is applied; `N/A` means no aggregation. Threshold count operations count matching points in the period.
- Scheduled reports are backend JSON configuration only, not configured through the admin UI. Each JSON definition specifies plant/parameter identity, time window and schedule, operations, workbook layout, and mail content. Microsoft 365 sender credentials, support address, allowed recipient domains, and other secrets belong in environment files.
- Report attachments exceeding the configured size limit fail; failed jobs use the documented retry policy and notify the support address after retries.
- Keep telemetry, application API, frontend, scheduler, and worker in separate processes.

## Current frontend layout work

- `apps/web/public/layouts/plant-device-groups.json` organizes a plant's device cards into named divisions. Device names are matched case-insensitively. Configured divisions start expanded and can be collapsed. Omitted devices remain in the `Other devices` section; a plant with no groups keeps the regular device grid.
- Selecting a device in plant search expands its group, scrolls to and focuses the card, and briefly animates a blue border. Hover still shows the live parameter preview. Opening the card uses `live-device-layout.json` for the device dashboard.
- `apps/web/public/layouts/live-device-layout.json` configures node-ID columns on device dashboards. Node IDs omitted from that file are hidden on that device view.
- `apps/web/public/layouts/detailed-plant-view.json` maps node IDs into a custom table. Value and unit are shown in bold; parameter name and timestamp are hidden. Zoom out, fit all columns, and reset controls are available.
- Historical trend/report selectors use `apps/web/src/components/useAutocompleteScroll.js` to preserve dropdown scroll position after selections.

Layout documentation and examples: `docs/live-view-layouts.md`.

## Transfer and setup notes

- Prerequisites in this repository's README: Node.js 24 LTS and npm 11, PostgreSQL 17 with TimescaleDB, MySQL for user records, Kafka 4.3.1, and Redis.
- On the destination machine, copy the source project folder, then run `npm ci` from its root. `node_modules` can be regenerated and `apps/web/dist` can be regenerated with `npm run build`.
- Recreate each application's `.env` from its `.env.example` on the destination. Transfer real secrets separately and securely; never commit them or include them in a public archive.
- Copy the PostgreSQL schema/indexes, Kafka topic setup, Redis configuration, JSON scheduled-report configs, and any required logo/layout files. Database data and external service data are not included in this source repository copy.
- Start each service as its own process using the root scripts in `package.json`. See `README.md` for the initial local-development commands.

## Suggested prompt for continuing in another assistant

> Continue work on the Central Historian project using `PROJECT_HANDOFF.md` and `README.md` as context. First inspect the current code and docs because they may be newer than this handoff. Preserve the existing architecture and explicit decisions in this handoff. Make changes only in the project workspace, and explain the files changed and checks performed.
