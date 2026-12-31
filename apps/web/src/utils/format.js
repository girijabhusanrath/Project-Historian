import { DateTime } from 'luxon';

export function formatNumber(value) {
  if (value === null || value === undefined) return '-';
  if (typeof value !== 'number') return String(value);
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 }).format(value);
}

export function formatTimestamp(value) {
  if (!value) return 'No data received';
  return DateTime.fromISO(value, { zone: 'utc' })
    .setZone('Asia/Kolkata')
    .toFormat('dd LLL yyyy, HH:mm:ss ZZZZ');
}

export function localIsoHoursAgo(hours = 1) {
  return DateTime.now().minus({ hours }).toUTC().toISO({ suppressMilliseconds: true });
}

export function nowIso() {
  return DateTime.now().toUTC().toISO({ suppressMilliseconds: true });
}
