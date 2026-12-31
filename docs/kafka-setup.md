# Kafka setup: KRaft single node

The service sends **one validated incoming HTTP plant payload as one Kafka record**. The consumer then expands that record into all of its device/node readings and uses a PostgreSQL batch insert.

## Partition recommendation

Use one topic with **12 partitions**; do not create a topic per plant and do not reserve a partition permanently for every plant.

- The payload key is `plant:<plantName>`, so all records for one plant stay ordered in one partition.
- At the expected rate, the platform produces roughly five full-plant payloads per second, not 5,000 Kafka records per second. The 5,000 scalar values are expanded and bulk-inserted by the consumer.
- Twelve partitions allow parallel consumer work while keeping a single KRaft broker light. Partitions are not extra durability on one broker.
- Select the count before production. Increasing partitions later changes key-to-partition mapping and can temporarily weaken ordering for a plant.

## Create the topics

Run the following in **PowerShell** after your single-node KRaft broker is listening on `localhost:9092`. Replace the Kafka folder with your actual 4.3.1 installation folder.

```powershell
$KafkaHome = 'C:\kafka_2.13-4.3.1'

& "$KafkaHome\bin\windows\kafka-topics.bat" --bootstrap-server localhost:9092 --create --if-not-exists --topic historian.telemetry.v1 --partitions 12 --replication-factor 1 --config cleanup.policy=delete --config retention.ms=21600000 --config segment.ms=900000 --config retention.bytes=-1

& "$KafkaHome\bin\windows\kafka-topics.bat" --bootstrap-server localhost:9092 --create --if-not-exists --topic historian.telemetry.dlq.v1 --partitions 3 --replication-factor 1 --config cleanup.policy=delete --config retention.ms=1209600000 --config segment.ms=3600000 --config retention.bytes=-1
```

`historian.telemetry.v1` uses six-hour retention (`21,600,000` ms). Its 15-minute segment roll makes expiry reasonably close to that target, but Kafka deletes closed log segments asynchronously: a record is retained for **at least** six hours and can remain slightly longer.

Database acknowledgement is handled separately: the consumer commits a Kafka offset only after the TimescaleDB transaction succeeds. Kafka retention is based on record age and cannot be configured to start its six-hour timer only after a consumer acknowledgement.

## Verify and protect the topics

```powershell
& "$KafkaHome\bin\windows\kafka-topics.bat" --bootstrap-server localhost:9092 --describe --topic historian.telemetry.v1

& "$KafkaHome\bin\windows\kafka-configs.bat" --bootstrap-server localhost:9092 --entity-type topics --entity-name historian.telemetry.v1 --describe
```

Set `auto.create.topics.enable=false` in your broker configuration, then restart the broker during a maintenance window. The Node.js service deliberately never auto-creates topics.

For this single-node KRaft broker, `replication-factor=1` is the only valid value. Producer `acks=all` confirms persistence on that one broker; it is not high-availability replication. Apache Kafka documents creation and topic overrides through `kafka-topics` / `kafka-configs`, and explains that retention is applied to log segments. [Kafka topic operations](https://kafka.apache.org/43/operations/basic-kafka-operations/), [Kafka topic configuration](https://kafka.apache.org/43/configuration/topic-configs/)
