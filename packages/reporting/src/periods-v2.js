import { DateTime, Duration } from 'luxon';

const unitMap = Object.freeze({
  second: 'seconds',
  minute: 'minutes',
  hour: 'hours',
  day: 'days',
  week: 'weeks',
  month: 'months'
});

function intervalDuration(interval, multiplier = 1) {
  const unit = unitMap[interval.unit];
  if (!unit) throw new Error(`Unsupported interval unit ${interval.unit}.`);
  return Duration.fromObject({ [unit]: interval.value * multiplier });
}

export function scheduleAnchor(trigger) {
  if (trigger.type !== 'TIME_INTERVAL') throw new Error('Time interval trigger is required.');
  const anchor = DateTime.fromISO(trigger.startAt, { zone: trigger.timezone });
  if (!anchor.isValid) throw new Error(`Invalid schedule anchor: ${trigger.startAt}`);
  return anchor;
}

export function periodForCycle(report, cycleNumber) {
  const trigger = report.trigger;
  if (trigger.type !== 'TIME_INTERVAL') throw new Error('Time interval trigger is required.');
  if (!Number.isSafeInteger(cycleNumber) || cycleNumber < 0) throw new Error('Cycle number must be a nonnegative safe integer.');
  if (trigger.repetitive === 0 && cycleNumber > 0) return null;

  const anchor = scheduleAnchor(trigger);
  let start;
  if (trigger.cycleMode === 'DAILY_ANCHORED') {
    start = anchor.plus({ days: cycleNumber });
  } else {
    start = anchor.plus(intervalDuration(trigger.interval, cycleNumber));
  }
  const endExclusive = start.plus(intervalDuration(trigger.interval));
  const triggerAt = endExclusive.plus({ minutes: trigger.afterPeriodEndMinutes });
  return {
    cycleNumber,
    start,
    endExclusive,
    triggerAt,
    displayEnd: endExclusive.minus({ seconds: 1 })
  };
}

function due(period, now) {
  return period && period.triggerAt.toMillis() <= now.toMillis();
}

export function latestDueCycle(report, now = DateTime.now().setZone(report.trigger.timezone)) {
  const trigger = report.trigger;
  if (trigger.type !== 'TIME_INTERVAL') return null;
  if (now instanceof Date) now = DateTime.fromJSDate(now, { zone: trigger.timezone });
  const anchor = scheduleAnchor(trigger);
  if (now.toMillis() < anchor.toMillis()) return null;
  if (trigger.repetitive === 0) return due(periodForCycle(report, 0), now) ? 0 : null;

  let estimate;
  if (trigger.cycleMode === 'DAILY_ANCHORED') {
    estimate = Math.max(0, Math.floor(now.diff(anchor, 'days').days));
  } else if (trigger.interval.unit === 'month') {
    estimate = Math.max(0, Math.floor(now.diff(anchor, 'months').months / trigger.interval.value));
  } else {
    const secondsPerUnit = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800 };
    const windowSeconds = trigger.interval.value * secondsPerUnit[trigger.interval.unit];
    estimate = Math.max(0, Math.floor((now.toMillis() - anchor.toMillis()) / 1000 / windowSeconds));
  }

  let cycle = estimate;
  while (cycle > 0 && !due(periodForCycle(report, cycle), now)) cycle -= 1;
  while (due(periodForCycle(report, cycle + 1), now)) cycle += 1;
  return due(periodForCycle(report, cycle), now) ? cycle : null;
}

export function nextCycle(report, cycleNumber) {
  if (report.trigger.repetitive === 0) return null;
  return periodForCycle(report, cycleNumber + 1);
}

export function nodeChangePeriod(previousObservedAt, currentObservedAt, timezone = 'Asia/Kolkata') {
  const start = DateTime.fromJSDate(new Date(previousObservedAt), { zone: 'utc' }).setZone(timezone);
  const endExclusive = DateTime.fromJSDate(new Date(currentObservedAt), { zone: 'utc' }).setZone(timezone);
  if (!start.isValid || !endExclusive.isValid || endExclusive.toMillis() <= start.toMillis()) {
    throw new Error('Node-change period must have an end timestamp after its previous trigger timestamp.');
  }
  return { start, endExclusive, displayEnd: endExclusive.minus({ seconds: 1 }) };
}
