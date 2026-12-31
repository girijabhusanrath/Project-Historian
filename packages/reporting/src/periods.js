import { DateTime } from 'luxon';

const WEEKDAYS = Object.freeze({
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sunday: 7
});

function atTime(dateTime, time) {
  const [hour, minute] = time.split(':').map(Number);
  return dateTime.set({ hour, minute, second: 0, millisecond: 0 });
}

function monthlyStart(reference, period) {
  return atTime(reference.startOf('month').set({ day: period.startDayOfMonth }), period.startTime);
}

function nextMonthlyStart(start, period) {
  return monthlyStart(start.plus({ months: 1 }).startOf('month'), period);
}

function quarterlyStart(reference, period) {
  const monthsSinceAnchor = (reference.month - period.startMonth + 12) % 3;
  return atTime(
    reference
      .startOf('month')
      .minus({ months: monthsSinceAnchor })
      .set({ day: period.startDayOfMonth }),
    period.startTime
  );
}

function nextQuarterlyStart(start, period) {
  return quarterlyStart(start.plus({ months: 3 }).startOf('month'), period);
}

function candidateStart(report, now) {
  const { period } = report;
  if (period.type === 'shift' || period.type === 'daily') {
    const start = atTime(now.startOf('day'), period.startTime);
    return start > now ? start.minus({ days: 1 }) : start;
  }
  if (period.type === 'weekly') {
    const start = atTime(
      now.startOf('week').plus({ days: WEEKDAYS[period.startDay] - 1 }),
      period.startTime
    );
    return start > now ? start.minus({ days: 7 }) : start;
  }
  const start = period.type === 'monthly' ? monthlyStart(now, period) : quarterlyStart(now, period);
  if (start <= now) return start;
  return period.type === 'monthly'
    ? monthlyStart(now.minus({ months: 1 }), period)
    : quarterlyStart(now.minus({ months: 3 }), period);
}

function periodEnd(start, period) {
  if (period.type === 'shift') return start.plus({ hours: 8 });
  if (period.type === 'daily') return start.plus({ days: 1 });
  if (period.type === 'weekly') return start.plus({ days: 7 });
  if (period.type === 'monthly') return nextMonthlyStart(start, period);
  return nextQuarterlyStart(start, period);
}

export function periodFromStart(report, start) {
  const normalizedStart = start.setZone(report.timezone).set({ second: 0, millisecond: 0 });
  const end = periodEnd(normalizedStart, report.period);
  return {
    start: normalizedStart,
    end,
    triggerAt: end.plus({ minutes: report.trigger.afterPeriodEndMinutes })
  };
}

export function previousPeriodStart(report, start) {
  if (report.period.type === 'shift' || report.period.type === 'daily')
    return start.minus({ days: 1 });
  if (report.period.type === 'weekly') return start.minus({ days: 7 });
  if (report.period.type === 'monthly')
    return monthlyStart(start.minus({ months: 1 }), report.period);
  return quarterlyStart(start.minus({ months: 3 }), report.period);
}

export function nextPeriodStart(report, start) {
  if (report.period.type === 'shift' || report.period.type === 'daily')
    return start.plus({ days: 1 });
  if (report.period.type === 'weekly') return start.plus({ days: 7 });
  if (report.period.type === 'monthly') return nextMonthlyStart(start, report.period);
  return nextQuarterlyStart(start, report.period);
}

/** Returns the newest complete period that has reached its configured trigger time. */
export function latestDuePeriod(report, now = DateTime.now().setZone(report.timezone)) {
  let period = periodFromStart(report, candidateStart(report, now));
  while (period.triggerAt > now) {
    period = periodFromStart(report, previousPeriodStart(report, period.start));
  }
  return period;
}

export function serialisePeriod(period) {
  return {
    startTime: period.start.toUTC().toISO(),
    endTime: period.end.toUTC().toISO(),
    triggerAt: period.triggerAt.toUTC().toISO(),
    startCompact: period.start.toFormat('yyyyLLdd-HHmm'),
    endCompact: period.end.toFormat('yyyyLLdd-HHmm'),
    startDisplay: period.start.toFormat('dd LLL yyyy HH:mm'),
    endDisplay: period.end.minus({ milliseconds: 1 }).toFormat('dd LLL yyyy HH:mm:ss')
  };
}
