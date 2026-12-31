# Create reporting platform Kafka topics on Linux

This guide creates the seven Kafka topics used by `apps/reporting-platform` on the current **single-broker Kafka setup**. The application has Kafka topic auto-creation disabled, so create and verify these topics before starting the outbox publisher or consumers.

## Current broker settings

The environment example uses `localhost:9092`. Replace this address in the commands if the reporting services reach the broker through a different hostname or port.

| Setting | Value for this deployment | Meaning |
| --- | --- | --- |
| Brokers | One broker, for example `localhost:9092` | Kafka server that accepts client connections and stores topic partitions. |
| Partitions | 3 per topic | Provides three partitions on this broker. A consumer group can use up to three concurrent consumers per topic, subject to how the application processes messages. |
| Replication factor | 1 | Each partition has one copy, because there is only one broker. |
| Minimum in-sync replicas | 1 | The one replica must be in sync for a write using `acks=all` to succeed. |
| Cleanup policy | `delete` | Removes old records according to each topic's retention time. |
| Retention | Per topic below | Request messages are retained indefinitely, node readings for 30 days, and notification events for 90 days. |

With one broker, Kafka cannot keep a replica on another server. If this broker or its disk fails, topic data may be unavailable or lost. `replication.factor=1` and `min.insync.replicas=1` are the correct topic settings for this one-broker deployment, but they do not provide broker-level fault tolerance.

## Topic list, keys, and clients

| Topic | Producer path | Consumer | Message key | Retention | Purpose |
| --- | --- | --- | --- | --- | --- |
| `historian.report.requested.v1` | PostgreSQL outbox publisher; events originate from scheduler, node monitor, or report retry | Report worker, group `historian-report-platform-worker` | `runId` | Indefinite (`-1`) | Requests generation for a persisted report execution. |
| `historian.report.generated.v1` | PostgreSQL outbox publisher; event originates from report worker | No consumer wired yet | `runId` | 90 days | Announces a generated report artifact. |
| `historian.report.failed.v1` | PostgreSQL outbox publisher; event originates from report worker | No consumer wired yet | `runId` | 90 days | Announces a final report generation failure. |
| `historian.mail.requested.v1` | PostgreSQL outbox publisher; events originate from report worker or mail retry path | Mail worker, group `historian-report-platform-mail` | `deliveryId` | Indefinite (`-1`) | Requests an email delivery. |
| `historian.mail.sent.v1` | PostgreSQL outbox publisher; event originates from mail worker | No consumer wired yet | `deliveryId` | 90 days | Announces successful SMTP delivery. |
| `historian.mail.failed.v1` | PostgreSQL outbox publisher; event originates from mail worker | No consumer wired yet | `deliveryId` | 90 days | Announces a final or uncertain email delivery failure. |
| `historian.node.readings.persisted.v1` | PostgreSQL outbox publisher; source is telemetry persistence for enabled trigger nodes | Node monitor, group `historian-report-platform-node-monitor` | Numeric `deviceNodeId` | 30 days | Carries persisted node readings for change detection and report triggering. |

The consumer groups above use the default `KAFKA_GROUP_PREFIX=historian-report-platform`. If you change that environment variable, the actual group names change to `${KAFKA_GROUP_PREFIX}-worker`, `${KAFKA_GROUP_PREFIX}-mail`, and `${KAFKA_GROUP_PREFIX}-node-monitor`.

The two topics `historian.report.dlq.v1` and `historian.mail.dlq.v1` are reserved in code but are not used by this version. Do not create them now.

## Partitions and message keys

Kafka stores each topic as one or more ordered partition logs. With three partitions on one broker, all three partitions are stored on that broker. Three partitions allow up to three consumer instances in one group to be assigned partitions for a topic; they do not add storage redundancy or increase the number of brokers.

The producer supplies a key with each message. Kafka hashes the key to select a partition, so messages with the same key go to the same partition and remain ordered within that partition. This application keys report requests by `runId`, mail events by `deliveryId`, and readings by numeric `deviceNodeId`. That keeps the events for a particular report run, mail delivery, or node together and ordered.

Use `cleanup.policy=delete`; do not use `compact`. Compaction could discard earlier node readings that share the same node ID key. Avoid changing partition counts after messages have been produced unless you have planned for how key-to-partition mapping and ordering may change.

## Broker and client details

- **Broker address:** set `KAFKA_BROKERS=localhost:9092` in `reporting-platform.env` when the reporting applications run on the same host or can reach the broker through that address. If they run on another machine or inside a container, use the broker's advertised hostname and port reachable from those applications.
- **Bootstrap server:** `--bootstrap-server` in the commands below is the address of this single broker. Kafka CLI tools use it to connect and retrieve cluster metadata.
- **Client ID:** the environment example sets `KAFKA_CLIENT_ID=historian-report-platform-v1`. It identifies the application client in Kafka logs and metrics; it is not a topic or consumer group.
- **Producer:** the reporting platform's outbox publisher sends the events after their PostgreSQL transaction commits. The producer enables idempotence and retries. For stronger write acknowledgement on this one broker, use `acks=all`; this only acknowledges the single broker and does not protect against its failure.
- **Consumer groups:** the report worker, mail worker, and node monitor each use their own group. Kafka tracks their offsets independently. Consumers start at the earliest retained message when their group has no committed offset, then resume from committed offsets.
- **Authentication:** commands below assume the Kafka CLI can connect using its current client settings. If the broker requires TLS or SASL, configure the Kafka CLI with the approved `--command-config` properties file and configure the application with matching security settings. Keep credentials out of shell history.

## Create the seven topics

Run these commands on a Linux host with the Kafka command-line tools installed and access to the broker. The tools are commonly located in `$KAFKA_HOME/bin`; add that directory to `PATH` or call the scripts by their full path.

Each command is separate so its topic name and retention are explicit. Three partitions are used for all topics; replication factor and minimum in-sync replicas are both 1 for the single broker.

```bash
# Report generation requests: retain until explicitly removed.
kafka-topics.sh --bootstrap-server localhost:9092 \
  --create --if-not-exists \
  --topic historian.report.requested.v1 \
  --partitions 3 --replication-factor 1 \
  --config cleanup.policy=delete \
  --config retention.ms=-1 \
  --config retention.bytes=-1 \
  --config min.insync.replicas=1

# Report generated notifications: retain for 90 days.
kafka-topics.sh --bootstrap-server localhost:9092 \
  --create --if-not-exists \
  --topic historian.report.generated.v1 \
  --partitions 3 --replication-factor 1 \
  --config cleanup.policy=delete \
  --config retention.ms=7776000000 \
  --config retention.bytes=-1 \
  --config min.insync.replicas=1

# Report failure notifications: retain for 90 days.
kafka-topics.sh --bootstrap-server localhost:9092 \
  --create --if-not-exists \
  --topic historian.report.failed.v1 \
  --partitions 3 --replication-factor 1 \
  --config cleanup.policy=delete \
  --config retention.ms=7776000000 \
  --config retention.bytes=-1 \
  --config min.insync.replicas=1

# Mail delivery requests: retain until explicitly removed.
kafka-topics.sh --bootstrap-server localhost:9092 \
  --create --if-not-exists \
  --topic historian.mail.requested.v1 \
  --partitions 3 --replication-factor 1 \
  --config cleanup.policy=delete \
  --config retention.ms=-1 \
  --config retention.bytes=-1 \
  --config min.insync.replicas=1

# Mail sent notifications: retain for 90 days.
kafka-topics.sh --bootstrap-server localhost:9092 \
  --create --if-not-exists \
  --topic historian.mail.sent.v1 \
  --partitions 3 --replication-factor 1 \
  --config cleanup.policy=delete \
  --config retention.ms=7776000000 \
  --config retention.bytes=-1 \
  --config min.insync.replicas=1

# Mail failure notifications: retain for 90 days.
kafka-topics.sh --bootstrap-server localhost:9092 \
  --create --if-not-exists \
  --topic historian.mail.failed.v1 \
  --partitions 3 --replication-factor 1 \
  --config cleanup.policy=delete \
  --config retention.ms=7776000000 \
  --config retention.bytes=-1 \
  --config min.insync.replicas=1

# Persisted node readings: retain for 30 days.
kafka-topics.sh --bootstrap-server localhost:9092 \
  --create --if-not-exists \
  --topic historian.node.readings.persisted.v1 \
  --partitions 3 --replication-factor 1 \
  --config cleanup.policy=delete \
  --config retention.ms=2592000000 \
  --config retention.bytes=-1 \
  --config min.insync.replicas=1
```

Retention values are milliseconds: 30 days is `2592000000`; 90 days is `7776000000`; `-1` disables time-based deletion. Indefinite request-topic retention uses storage over time, so monitor broker disk usage and plan cleanup or archival if the event volume grows.

## Verify creation and settings

List topics:

```bash
kafka-topics.sh --bootstrap-server localhost:9092 --list
```

Describe partition leaders and replicas:

```bash
kafka-topics.sh --bootstrap-server localhost:9092 \
  --describe --topic historian.report.requested.v1

kafka-topics.sh --bootstrap-server localhost:9092 \
  --describe --topic historian.node.readings.persisted.v1
```

Inspect topic-level settings:

```bash
kafka-configs.sh --bootstrap-server localhost:9092 \
  --entity-type topics --entity-name historian.node.readings.persisted.v1 \
  --describe
```

Repeat the describe commands for all seven topics. Confirm three partitions, one replica per partition, `cleanup.policy=delete`, the intended retention, and `min.insync.replicas=1`.

## Operational notes

- The node-reading topic retains events for 30 days. The node monitor must recover and catch up within that window; readings older than the retention window may be deleted before processing. Monitor node-monitor consumer lag and broker disk usage.
- Indefinite retention on the two request topics helps preserve work while consumers are offline, but it is not a backup. With one broker, back up Kafka data and monitor disk capacity.
- The platform uses at-least-once delivery. A crash after Kafka accepts an event but before PostgreSQL records it as published can produce a duplicate. Consumers use PostgreSQL execution, delivery, and checkpoint state to suppress duplicate work.
- Starting a consumer group with no committed offset causes it to read from the earliest retained message. Replaying retained messages is expected and guarded by database state.
- Create all seven topics before starting the outbox publisher, report worker, mail worker, or node monitor. The application does not create them automatically.
