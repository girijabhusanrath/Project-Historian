export const INDIA_TIME_ZONE = 'Asia/Kolkata';

export function epochSecondsToDate(epochSeconds) {
  if (!Number.isFinite(epochSeconds) || epochSeconds <= 0) {
    throw new RangeError('timestamp must be a positive Unix epoch value in seconds');
  }

  return new Date(epochSeconds * 1000);
}

export function roundToFourDecimals(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.round((value + Number.EPSILON) * 10_000) / 10_000
    : value;
}
