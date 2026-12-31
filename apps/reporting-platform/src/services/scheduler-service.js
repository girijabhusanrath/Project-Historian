import { ExecutionRepository } from '../repositories/execution-repository.js';

export class ReportSchedulerService {
  constructor({ pool, config, logger }) {
    this.repository = new ExecutionRepository(pool);
    this.config = config;
    this.logger = logger;
    this.timer = null;
    this.busy = false;
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const result = await this.repository.scheduleDueReports(new Date(), this.config.REPORT_MAX_BACKLOG);
      if (result.created.length) this.logger.info({ count: result.created.length, runs: result.created }, 'Due report windows enqueued');
      if (result.backlogWarnings.length) this.logger.warn({ reports: result.backlogWarnings }, 'Report catch-up is processing the backlog in capped batches');
    } finally {
      this.busy = false;
    }
  }

  async start() {
    await this.tick();
    this.timer = setInterval(() => this.tick().catch((error) => this.logger.error({ err: error }, 'Scheduler poll failed')),
      this.config.REPORT_SCHEDULER_POLL_SECONDS * 1000);
    this.timer.unref();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
  }
}
