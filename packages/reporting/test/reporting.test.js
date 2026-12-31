import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { DateTime } from 'luxon';
import { scheduledReportSchema } from '../src/config.js';
import { buildReportWorkbook } from '../src/excel.js';
import { latestDuePeriod } from '../src/periods.js';
import { queryReportData } from '../src/query.js';

async function sampleReport() {
  const source = new URL(
    '../../../config/scheduled-reports/bf1-shift-a.example.json',
    import.meta.url
  );
  return scheduledReportSchema.parse(JSON.parse(await readFile(source, 'utf8')));
}

test('accepts detailed static report configuration and calculates a completed shift', async () => {
  const report = await sampleReport();
  const period = latestDuePeriod(
    report,
    DateTime.fromISO('2026-10-03T14:15:00', { zone: 'Asia/Kolkata' })
  );
  assert.equal(period.start.toFormat('HH:mm'), '06:00');
  assert.equal(period.end.toFormat('HH:mm'), '14:00');
  assert.equal(period.end.diff(period.start, 'hours').hours, 8);
});

test('writes configured headings, scalar outputs, and derived Excel formulas', async () => {
  const report = await sampleReport();
  const period = latestDuePeriod(
    report,
    DateTime.fromISO('2026-10-03T14:15:00', { zone: 'Asia/Kolkata' })
  );
  const data = new Map(
    report.parameters.map((parameter) => [
      parameter.id,
      { parameter, rows: [{ sampleTime: period.start.toUTC().toISO(), value: 42 }] }
    ])
  );
  const workbook = buildReportWorkbook({ report, period, reportData: data, fileName: 'test.xlsx' });
  const sheet = workbook.getWorksheet(report.workbook.sheetName);
  assert.equal(sheet.getCell('A1').value, 'BF-1 Electrical Shift A Report');
  assert.equal(sheet.getCell('A4').value, null);
  assert.equal(sheet.getCell('A4').fill.fgColor.argb, 'FF000000');
  assert.equal(sheet.getColumn(1).width, 42);
  assert.equal(sheet.getCell('B6').value, 42);
  assert.equal(sheet.getCell('B11').value.formula, 'B6+B8-B9+B12');
  assert.equal(sheet.getCell('B12').value, null);
});

test('handles inclusive end-of-day daily and monthly reporting boundaries', async () => {
  const base = await sampleReport();
  const daily = scheduledReportSchema.parse({
    ...base,
    id: 'bf1-daily-example',
    period: {
      type: 'daily',
      startTime: '00:00',
      endTime: '23:59',
      endBoundary: 'inclusiveMinute'
    }
  });
  const dailyPeriod = latestDuePeriod(
    daily,
    DateTime.fromISO('2026-10-03T00:10:00', { zone: 'Asia/Kolkata' })
  );
  assert.equal(dailyPeriod.start.toISO(), '2026-10-02T00:00:00.000+05:30');
  assert.equal(dailyPeriod.end.toISO(), '2026-10-03T00:00:00.000+05:30');

  const monthly = scheduledReportSchema.parse({
    ...base,
    id: 'bf1-monthly-example',
    period: {
      type: 'monthly',
      startDayOfMonth: 15,
      startTime: '00:00',
      endDayOfMonth: 14,
      endTime: '23:59',
      endBoundary: 'inclusiveMinute'
    }
  });
  const monthlyPeriod = latestDuePeriod(
    monthly,
    DateTime.fromISO('2026-10-16T00:10:00', { zone: 'Asia/Kolkata' })
  );
  assert.equal(monthlyPeriod.start.toISO(), '2026-09-15T00:00:00.000+05:30');
  assert.equal(monthlyPeriod.end.toISO(), '2026-10-15T00:00:00.000+05:30');
});

test('calculates the previous complete quarterly period from its configured start month', async () => {
  const base = await sampleReport();
  const quarterly = scheduledReportSchema.parse({
    ...base,
    id: 'bf1-quarterly-example',
    period: {
      type: 'quarterly',
      startMonth: 1,
      startDayOfMonth: 1,
      startTime: '00:00',
      endDayOfMonth: 'lastDay',
      endTime: '23:59',
      endBoundary: 'inclusiveMinute'
    }
  });
  const period = latestDuePeriod(
    quarterly,
    DateTime.fromISO('2026-05-01T08:00:00', { zone: 'Asia/Kolkata' })
  );
  assert.equal(period.start.toISO(), '2026-01-01T00:00:00.000+05:30');
  assert.equal(period.end.toISO(), '2026-04-01T00:00:00.000+05:30');
});

test('does not turn missing data into zero for arithmetic with an Excel cell', async () => {
  const report = await sampleReport();
  const parameter = report.parameters.find((item) => item.id === 'fdr25-maximum-plus-cell');
  const minimalReport = { ...report, parameters: [parameter] };
  const period = latestDuePeriod(
    report,
    DateTime.fromISO('2026-10-03T14:15:00', { zone: 'Asia/Kolkata' })
  );
  const pool = {
    async query() {
      return { rows: [{ sample_time: period.start.toUTC().toISO(), value: null }] };
    }
  };

  const results = await queryReportData(pool, minimalReport, period);
  assert.equal(results.get(parameter.id).rows[0].value, null);
  assert.equal(results.get(parameter.id).rows[0].excelFormula, undefined);
});
