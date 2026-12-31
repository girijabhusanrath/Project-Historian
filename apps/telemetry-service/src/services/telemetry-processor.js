import { buildAlertChanges } from './alert-service.js';
import { expandTelemetryEvent } from './normalizer.js';

export class TelemetryProcessor {
  constructor({ configurationRepository, historianRepository, liveStateService, logger, metrics }) {
    this.configurationRepository = configurationRepository;
    this.historianRepository = historianRepository;
    this.liveStateService = liveStateService;
    this.logger = logger;
    this.metrics = metrics;
  }

  async prepare(events) {
    await this.configurationRepository.ensureFresh();
    return events.flatMap((event) => expandTelemetryEvent(event, this.configurationRepository));
  }

  async processReadings(readings, eventCount) {
    const insertedReadings = await this.historianRepository.persist(readings, buildAlertChanges);
    await this.liveStateService.applyReadings(insertedReadings);

    this.metrics.readingsPersisted.inc(insertedReadings.length);
    this.logger.debug(
      { events: eventCount, readings: readings.length, insertedReadings: insertedReadings.length },
      'Telemetry batch processed'
    );

    return { readings: readings.length, insertedReadings: insertedReadings.length };
  }
}
