import { DateTime } from 'luxon';

export function templateValues({
  report,
  period,
  fileName,
  generatedAt = DateTime.now().setZone(report.timezone)
}) {
  return {
    reportId: report.id,
    reportName: report.reportName,
    plantName: report.plantName,
    periodStart: period.start.toFormat('dd LLL yyyy HH:mm'),
    periodEnd: period.end.minus({ milliseconds: 1 }).toFormat('dd LLL yyyy HH:mm:ss'),
    periodStartDate: period.start.toFormat('dd LLL yyyy'),
    periodEndDate: period.end.minus({ milliseconds: 1 }).toFormat('dd LLL yyyy'),
    periodStartCompact: period.start.toFormat('yyyyLLdd-HHmm'),
    periodEndCompact: period.end.toFormat('yyyyLLdd-HHmm'),
    generatedAt: generatedAt.toFormat('dd LLL yyyy HH:mm:ss'),
    fileName
  };
}

export function renderTemplate(template, values) {
  return template.replace(
    /{{([A-Za-z][A-Za-z0-9]*)}}/g,
    (_match, name) => values[name] ?? `{{${name}}}`
  );
}
