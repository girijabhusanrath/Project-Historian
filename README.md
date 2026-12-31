# Central Historian

Production-oriented industrial historian implemented as three independent JavaScript ES-module applications:

- `apps/telemetry-service`: edge ingestion, Kafka, TimescaleDB persistence, alert processing, Redis live state and WebSocket delivery.
- `apps/application-api`: authentication, authorization, historian queries, alerts, reports and exports.
- `apps/web`: React/Vite frontend.

The repository intentionally does **not** create database tables, Kafka topics, or Redis instances. Provision them using the agreed architecture in `docs/`.

## Prerequisites

- Node.js 24 LTS and npm 11.
- PostgreSQL 17 with TimescaleDB and the agreed schema.
- MySQL user table with Argon2id password hashes.
- Apache Kafka 4.3.1 topics described in [Kafka setup](docs/kafka-setup.md).
- Redis with settings described in [Redis setup](docs/redis-setup.md).

To customize plant device divisions, live device columns, and the Detailed Plant View table, edit the JSON layouts described in [Live view layouts](docs/live-view-layouts.md).

## First setup

1. Copy each `.env.example` to `.env` in its application folder and set real secrets/connection strings.
2. Create the two required unique indexes documented in [architecture](docs/architecture.md).
3. Install exact locked dependencies with `npm ci`.
4. Start each application in a separate terminal:

   ```powershell
   npm run dev:telemetry
   npm run dev:api
   npm run dev:web
   ```

5. Open `http://127.0.0.1:5173`.

Run quality checks with:

```powershell
npm run lint
npm run test
npm run build
```
