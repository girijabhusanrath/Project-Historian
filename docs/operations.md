# Operations handoff

## Service startup order

1. PostgreSQL/TimescaleDB, MySQL, Redis and Kafka must be healthy.
2. Start `telemetry-service`; its `/ready` endpoint becomes ready after configuration cache load and Kafka consumer startup.
3. Start `application-api`; its `/ready` endpoint verifies PostgreSQL, MySQL and Redis.
4. Serve the compiled `apps/web/dist` through IIS or Nginx in production.

## Reverse proxy routes

| Public route       | Upstream                                                                               |
| ------------------ | -------------------------------------------------------------------------------------- |
| `/api/*`           | Application API on `127.0.0.1:3000`                                                    |
| `/telemetry-api/*` | Telemetry Service on `127.0.0.1:3001`, strip `/telemetry-api` prefix and retain `/api` |
| `/ws/live`         | Telemetry Service WebSocket on `127.0.0.1:3001`                                        |
| all other routes   | React static build, with SPA fallback to `index.html`                                  |

Use HTTPS in production and set `COOKIE_SECURE=true`. Keep `JWT_SECRET`, database credentials, Redis credential and edge API keys out of source control.

## Observability

- Telemetry metrics: `http://127.0.0.1:3001/metrics`
- Application metrics: `http://127.0.0.1:3000/metrics`
- Health: `/health`; readiness: `/ready` on both services.
- Monitor Kafka consumer lag, Kafka dead-letter volume, PostgreSQL connection usage, Redis memory, request latency and alert volume.

## Edge device request

Send `POST /api/v1/ingest/bf1` to Telemetry Service with `Content-Type: application/json`. The route has no API authentication and accepts exactly one matching plant in its body (for example `BF-1` on the `bf1` route). A successful `202 Accepted` confirms Kafka accepted the full plant payload; it does not confirm that TimescaleDB has already completed writing it.
