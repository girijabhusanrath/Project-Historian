import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCellByCoord } from '@office-kit/xlsx/worksheet';
import { fromFile } from '@office-kit/xlsx/node';
import { loadWorkbook } from '@office-kit/xlsx/io';
import { validateReportConfiguration } from '@historian/reporting/config-v2';
import { periodForCycle } from '@historian/reporting/periods-v2';
import { buildReportWorkbookV2 } from '@historian/reporting/workbook-v2';

const here = dirname(fileURLToPath(import.meta.url));
const examplePath = resolve(here, '../examples/hourly-json-report.json');
const outputFile = resolve(here, '../examples/generated-pump-flow-report.xlsx');

const report = JSON.parse(await readFile(examplePath, 'utf8'));
const validation = validateReportConfiguration(report);
assert.equal(validation.valid, true, JSON.stringify(validation.errors, null, 2));

const period = periodForCycle(report, 0);
const runId = randomUUID();
const values = new Map([
  ['flow-sum', {
    definition: report.metrics[0],
    rows: [{ sampleTime: period.start.toUTC().toISO(), value: 123.456 }]
  }]
]);
const bytes = await buildReportWorkbookV2({
  report,
  reportData: values,
  period,
  runId,
  fileName: `pump-flow-hourly_20261125-090800_20261125-100759_${runId}.xlsx`,
  templateRoot: resolve(here, '../../../config/report-templates')
});
assert.ok(bytes.byteLength > 0, 'workbook serialization returned no bytes');
await writeFile(outputFile, bytes);

const fileInfo = await stat(outputFile);
assert.ok(fileInfo.size > 0, 'generated .xlsx file is empty');
const workbook = await loadWorkbook(fromFile(outputFile));
const sheet = workbook.sheets.find((entry) => entry.sheet.title === 'Summary')?.sheet;
assert.ok(sheet, 'generated workbook is missing the Summary sheet');

const valueAt = (address) => getCellByCoord(sheet, address)?.value;
assert.equal(valueAt('A4'), 'Flow total', 'metric label was not written');
assert.equal(valueAt('B4'), 123.46, 'metric value or configured precision is incorrect');
assert.equal(valueAt('B1'), '25 Nov 2026 09:08:00', 'period start metadata is incorrect');
assert.equal(valueAt('B2'), '25 Nov 2026 10:07:59', 'displayed period end is incorrect');
assert.match(String(valueAt('B3')), /^\d{2} [A-Z][a-z]{2} 2026 \d{2}:\d{2}:\d{2}$/, 'generated-at metadata is missing or malformed');

process.stdout.write(JSON.stringify({
  status: 'passed',
  file: outputFile,
  fileBytes: fileInfo.size,
  sheet: sheet.title,
  periodStart: valueAt('B1'),
  periodEnd: valueAt('B2'),
  generatedAt: valueAt('B3'),
  metricLabel: valueAt('A4'),
  metricValue: valueAt('B4')
}, null, 2) + '\n');
