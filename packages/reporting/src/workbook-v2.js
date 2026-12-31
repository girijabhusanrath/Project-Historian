import {
  addWorksheet,
  createWorkbook,
  getSheet,
  setSheetState
} from '@office-kit/xlsx/workbook';
import { makeFormula } from '@office-kit/xlsx/cell';
import {
  addChartAt
} from '@office-kit/xlsx/drawing';
import {
  makeAreaChart,
  makeBarChart,
  makeBarSeries,
  makeChartSpace,
  makeDoughnutChart,
  makeLineChart,
  makePieChart,
  makeRadarChart,
  makeScatterChart,
  makeScatterSeries
} from '@office-kit/xlsx/chart';
import { fromFile } from '@office-kit/xlsx/node';
import { loadWorkbook, workbookToBytes } from '@office-kit/xlsx/io';
import {
  mergeCells,
  setCellByCoord as setSheetCell,
  setColumnWidth,
  setFreezePanes,
  setRowHeight
} from '@office-kit/xlsx/worksheet';
import { setCellStyle } from '@office-kit/xlsx/styles';
import { DateTime } from 'luxon';
import { readFile } from 'node:fs/promises';
import { resolveUnderRoot } from './config-v2.js';
import { addConditionalFormatting, addTable } from '@office-kit/xlsx/worksheet';
import { addImageAt, loadImage } from '@office-kit/xlsx/drawing';

function excelColor(value) {
  if (typeof value !== 'string') return value;
  const hex = value.replace(/^#/, '').toUpperCase();
  return { rgb: hex.length === 6 ? `FF${hex}` : hex };
}

function normalizeStyle(style = {}) {
  const result = {};
  if (style.font) {
    result.font = { ...style.font };
    if (style.font.color) result.font.color = excelColor(style.font.color);
  }
  if (style.fill) {
    result.fill = { ...style.fill };
    if (style.fill.fgColor) result.fill.fgColor = excelColor(style.fill.fgColor);
    if (style.fill.bgColor) result.fill.bgColor = excelColor(style.fill.bgColor);
  }
  if (style.border) result.border = style.border;
  if (style.alignment) result.alignment = style.alignment;
  if (style.protection) result.protection = style.protection;
  if (style.numberFormat) result.numberFormat = style.numberFormat;
  return result;
}

function contextValues({ report, period, runId, fileName, generatedAt, trigger }) {
  const generated = generatedAt ?? DateTime.now().setZone('Asia/Kolkata');
  const start = period.start;
  const endExclusive = period.endExclusive;
  const displayEnd = period.displayEnd ?? endExclusive.minus({ seconds: 1 });
  return {
    'report.id': report.report.id,
    'report.name': report.report.name,
    'period.start': start.toFormat('dd LLL yyyy HH:mm:ss'),
    'period.end': displayEnd.toFormat('dd LLL yyyy HH:mm:ss'),
    'period.endExclusive': endExclusive.toFormat('dd LLL yyyy HH:mm:ss'),
    'period.startDate': start.toFormat('dd LLL yyyy'),
    'period.endDate': displayEnd.toFormat('dd LLL yyyy'),
    'period.startCompact': start.toFormat('yyyyLLdd-HHmmss'),
    'period.endCompact': displayEnd.toFormat('yyyyLLdd-HHmmss'),
    'generatedAt': generated.setZone('Asia/Kolkata').toFormat('dd LLL yyyy HH:mm:ss'),
    'run.id': runId,
    'file.name': fileName ?? '',
    'trigger.nodeId': trigger?.deviceNodeId ?? trigger?.triggerNodeId ?? '',
    'trigger.value': trigger?.currentValue ?? '',
    'trigger.correction': trigger?.correction ?? false,
    'trigger.correctionReason': trigger?.correctionReason ?? ''
  };
}

function resultValue(reportData, type, ref) {
  if (type === 'LITERAL') return ref;
  if (type === 'CONTEXT') return reportData.context[ref] ?? '';
  const result = reportData.values.get(ref);
  return result?.rows?.[0]?.value ?? null;
}

function assignValue(workbook, sheet, address, value, style) {
  const cellValue = value && typeof value === 'object' && value.formula
    ? makeFormula(value.formula.slice(1))
    : value;
  const cell = setSheetCell(sheet, address, cellValue ?? null);
  if (style && Object.keys(style).length) setCellStyle(workbook, cell, normalizeStyle(style));
  return cell;
}

function outputPrecision(value, precision) {
  if (typeof value !== 'number' || precision === undefined) return value;
  const scale = 10 ** precision;
  return Math.round((value + Number.EPSILON) * scale) / scale;
}

function writeValueOutput(workbook, sheets, output, label, rows, style = {}, precision) {
  const sheet = sheets.get(output.sheet);
  if (!sheet) throw new Error(`Workbook output refers to missing sheet ${output.sheet}.`);
  if (output.type === 'CELL') {
    assignValue(workbook, sheet, output.labelCell, label, style.label ?? {});
    const row = rows[0] ?? { value: null };
    assignValue(workbook, sheet, output.valueCell, row.excelFormula ? row : outputPrecision(row.value, precision), style.value ?? {});
    return;
  }
  const start = output.startCell;
  const column = /^([A-Z]+)(\d+)$/.exec(start);
  if (!column) throw new Error(`Invalid table start cell ${start}.`);
  const startRow = Number(column[2]);
  const startCol = column[1];
  const lettersToNumber = (letters) => [...letters].reduce((value, char) => value * 26 + char.charCodeAt(0) - 64, 0);
  const numberToLetters = (value) => {
    let current = value;
    let result = '';
    while (current > 0) {
      const remainder = (current - 1) % 26;
      result = String.fromCharCode(65 + remainder) + result;
      current = Math.floor((current - 1) / 26);
    }
    return result;
  };
  const startColumn = lettersToNumber(startCol);
  let rowIndex = startRow;
  if (output.includeHeaders !== false) {
    assignValue(workbook, sheet, `${numberToLetters(startColumn)}${rowIndex}`, output.timeHeader ?? 'Sample Time', style.label ?? {});
    assignValue(workbook, sheet, `${numberToLetters(startColumn + 1)}${rowIndex}`, output.valueHeader ?? 'Value', style.label ?? {});
    rowIndex += 1;
  }
  for (const row of rows) {
    assignValue(workbook, sheet, `${numberToLetters(startColumn)}${rowIndex}`, new Date(row.sampleTime), style.value ?? {});
    assignValue(workbook, sheet, `${numberToLetters(startColumn + 1)}${rowIndex}`, row.excelFormula ? row : outputPrecision(row.value, precision), style.value ?? {});
    rowIndex += 1;
  }
}

function excelSheetRef(sheetName, address) {
  const escaped = sheetName.replaceAll("'", "''");
  const absoluteRange = address.split(':').map((cell) => {
    const match = /^([A-Z]+)(\d+)$/.exec(cell);
    if (!match) throw new Error(`Invalid chart data range ${address}.`);
    return `$${match[1]}$${match[2]}`;
  }).join(':');
  return `'${escaped}'!${absoluteRange}`;
}

function columnName(value) {
  let current = value;
  let result = '';
  while (current > 0) {
    const remainder = (current - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    current = Math.floor((current - 1) / 26);
  }
  return result;
}

function anchorMarker(address) {
  const match = /^([A-Z]+)(\d+)$/.exec(address);
  if (!match) throw new Error(`Invalid chart anchor cell ${address}.`);
  const col = [...match[1]].reduce((value, character) => value * 26 + character.charCodeAt(0) - 64, 0);
  return { col: col - 1, colOff: 0, row: Number(match[2]) - 1, rowOff: 0 };
}

function buildClassicChart(chart, dataRef, categoryRef) {
  const values = {
    ref: dataRef,
    formatCode: '0.0000'
  };
  const categories = { ref: categoryRef, cacheKind: 'num', formatCode: 'dd mmm yyyy hh:mm:ss' };
  const baseSeries = { idx: 0, order: 0, tx: { kind: 'literal', value: chart.title }, cat: categories, val: values };
  const xAxis = chart.xAxis ?? {};
  const yAxis = chart.yAxis ?? {};
  const axes = {
    catAx: {
      axId: 100,
      crossAx: 200,
      position: 'b',
      title: xAxis.title ? { text: xAxis.title } : undefined,
      numFmt: xAxis.numberFormat ? { formatCode: xAxis.numberFormat, sourceLinked: false } : undefined
    },
    valAx: {
      axId: 200,
      crossAx: 100,
      position: 'l',
      majorGridlines: true,
      title: yAxis.title ? { text: yAxis.title } : undefined,
      numFmt: yAxis.numberFormat ? { formatCode: yAxis.numberFormat, sourceLinked: false } : undefined,
      scaling: {
        min: yAxis.minimum ?? undefined,
        max: yAxis.maximum ?? undefined
      }
    }
  };
  let kind;
  switch (chart.chartType) {
    case 'LINE':
      kind = makeLineChart({ series: [{ ...baseSeries, marker: { symbol: 'circle', size: 4 } }], axIds: [100, 200] });
      break;
    case 'BAR':
      kind = makeBarChart({ series: [makeBarSeries(baseSeries)], barDir: 'bar', axIds: [100, 200] });
      break;
    case 'COLUMN':
      kind = makeBarChart({ series: [makeBarSeries(baseSeries)], barDir: 'col', axIds: [100, 200] });
      break;
    case 'AREA':
      kind = makeAreaChart({ series: [makeBarSeries(baseSeries)], axIds: [100, 200] });
      break;
    case 'PIE':
      kind = makePieChart({ series: [makeBarSeries(baseSeries)] });
      break;
    case 'DOUGHNUT':
      kind = makeDoughnutChart({ series: [makeBarSeries(baseSeries)] });
      break;
    case 'SCATTER':
      kind = makeScatterChart({ series: [makeScatterSeries({ idx: 0, order: 0, xVal: { ref: categoryRef, formatCode: 'dd mmm yyyy hh:mm:ss' }, yVal: values })], axIds: [100, 200] });
      break;
    case 'RADAR':
      kind = makeRadarChart({ series: [makeBarSeries(baseSeries)], axIds: [100, 200] });
      break;
    default:
      return null;
  }
  const plotArea = chart.chartType === 'PIE' || chart.chartType === 'DOUGHNUT'
    ? { chart: kind }
    : { chart: kind, ...axes };
  const legendPosition = { top: 't', bottom: 'b', left: 'l', right: 'r' }[chart.legendPosition];
  return {
    space: makeChartSpace({
      plotArea,
      title: chart.title,
      legend: legendPosition ? { position: legendPosition } : undefined,
      dispBlanksAs: 'gap'
    })
  };
}

function addWorkbookCharts(workbook, sheets, report, values) {
  if (!report.workbook.charts.length) return;
  const dataSheetName = '__report_chart_data';
  if (getSheet(workbook, dataSheetName)) throw new Error(`Reserved chart data sheet ${dataSheetName} already exists.`);
  const dataSheet = addWorksheet(workbook, dataSheetName);
  setSheetState(workbook, dataSheetName, 'veryHidden');
  let col = 1;
  for (const chart of report.workbook.charts) {
    const chartRows = values.get(`chart:${chart.id}`)?.rows ?? [];
    setSheetCell(dataSheet, `${columnName(col)}1`, `${chart.title} time`);
    setSheetCell(dataSheet, `${columnName(col + 1)}1`, chart.title);
    chartRows.forEach((row, index) => {
      const targetRow = index + 2;
      setSheetCell(dataSheet, `${columnName(col)}${targetRow}`, new Date(row.sampleTime));
      setSheetCell(dataSheet, `${columnName(col + 1)}${targetRow}`, row.value);
    });
    const lastRow = Math.max(2, chartRows.length + 1);
    const timeColumn = columnName(col);
    const valueColumn = columnName(col + 1);
    const chartRef = buildClassicChart(
      chart,
      excelSheetRef(dataSheetName, `${valueColumn}2:${valueColumn}${lastRow}`),
      excelSheetRef(dataSheetName, `${timeColumn}2:${timeColumn}${lastRow}`)
    );
    if (!chartRef) throw new Error(`Chart type ${chart.chartType} is not yet supported by the configured renderer.`);
    const sheet = sheets.get(chart.sheet);
    if (!sheet) throw new Error(`Chart ${chart.id} refers to missing sheet ${chart.sheet}.`);
    const drawing = addChartAt(sheet, chart.anchor.from, chartRef, { widthPx: 640, heightPx: 340 });
    drawing.anchor = {
      kind: 'twoCell',
      from: anchorMarker(chart.anchor.from),
      to: anchorMarker(chart.anchor.to),
      editAs: 'twoCell'
    };
    col += 2;
  }
}

async function writeJsonSheets(report, reportData, templateRoot) {
  const workbook = createWorkbook();
  workbook.properties = {
    title: report.report.name,
    creator: 'Central Historian',
    created: new Date().toISOString(),
    modified: new Date().toISOString()
  };
  const sheets = new Map();
  for (const definition of report.workbook.sheets) {
    const sheet = addWorksheet(workbook, definition.name, { index: definition.order - 1, state: definition.state ?? 'visible' });
    sheets.set(definition.name, sheet);
    for (const column of definition.columns ?? []) {
      const index = [...column.column].reduce((value, char) => value * 26 + char.charCodeAt(0) - 64, 0);
      setColumnWidth(sheet, index, column.width);
    }
    for (const [rowIndex, row] of (definition.rows ?? []).entries()) {
      if (row.height !== undefined) setRowHeight(sheet, rowIndex + 1, row.height);
      for (const [address, cell] of Object.entries(row.cells)) {
        const value = cell.value.type === 'FORMULA'
          ? makeFormula(cell.value.formula.slice(1))
          : resultValue(reportData, cell.value.type, cell.value.ref);
        assignValue(workbook, sheet, address, value, cell.style);
      }
    }
    for (const range of definition.mergedCells ?? []) mergeCells(sheet, range);
    if (definition.freezePanes) setFreezePanes(sheet, { rows: definition.freezePanes.row ?? 0, cols: definition.freezePanes.column ?? 0 });
    for (const table of definition.tables ?? []) addTable(sheet, table);
    for (const conditionalFormatting of definition.conditionalFormatting ?? []) {
      addConditionalFormatting(sheet, conditionalFormatting);
    }
    for (const image of definition.images ?? []) {
      const imagePath = resolveUnderRoot(templateRoot, image.file);
      const imageBytes = await readFile(imagePath);
      const drawing = addImageAt(sheet, image.anchor, await loadImage(imageBytes), {
        widthPx: image.widthPx,
        heightPx: image.heightPx
      });
      if (image.altText) drawing.content.picture.descr = image.altText;
    }
    if (definition.print) {
      sheet.printOptions = definition.print.printOptions;
      sheet.pageMargins = definition.print.pageMargins;
      sheet.pageSetup = definition.print.pageSetup;
      sheet.headerFooter = definition.print.headerFooter;
    }
  }
  for (const formula of report.workbook.formulas) {
    const sheet = sheets.get(formula.sheet);
    if (!sheet) throw new Error(`Formula ${formula.id} refers to missing sheet ${formula.sheet}.`);
    assignValue(workbook, sheet, formula.labelCell, formula.label);
    assignValue(workbook, sheet, formula.valueCell, { formula: formula.formula });
  }
  for (const metric of report.metrics) {
    const output = metric.output;
    const rows = reportData.values.get(metric.id)?.rows ?? [];
    writeValueOutput(workbook, sheets, output, metric.name, rows, {}, metric.precision);
  }
  for (const calculation of report.calculations) {
    if (!calculation.output) continue;
    writeValueOutput(
      workbook,
      sheets,
      calculation.output,
      calculation.name,
      reportData.values.get(calculation.id)?.rows ?? [],
      {},
      calculation.precision
    );
  }
  return { workbook, sheets };
}

async function loadTemplateWorkbook(report, templateRoot) {
  const templatePath = resolveUnderRoot(templateRoot, report.template.file);
  const workbook = await loadWorkbook(fromFile(templatePath));
  const sheets = new Map();
  for (const name of report.template.validation.requiredSheets) {
    const sheet = getSheet(workbook, name);
    if (!sheet) throw new Error(`Validated template sheet ${name} disappeared before generation.`);
    sheets.set(name, sheet);
  }
  return { workbook, sheets };
}

function writeTemplateMappings(workbook, sheets, report, reportData) {
  for (const [key, target] of Object.entries(report.workbook.metadata)) {
    const sheet = sheets.get(target.sheet);
    if (!sheet) throw new Error(`Metadata ${key} refers to missing template sheet ${target.sheet}.`);
    assignValue(workbook, sheet, target.cell, reportData.context[key === 'generatedAt' ? 'generatedAt' : `period.${key === 'periodStart' ? 'start' : 'end'}`]);
  }
  for (const mapping of report.workbook.mappings) {
    const sheet = sheets.get(mapping.target.sheet);
    if (!sheet) throw new Error(`Mapping refers to missing template sheet ${mapping.target.sheet}.`);
    const source = mapping.source;
    const value = source.type === 'FORMULA'
      ? { formula: source.formula }
      : resultValue(reportData, source.type, source.ref);
    assignValue(workbook, sheet, mapping.target.cell, value);
  }
  for (const metric of report.metrics) {
    if (!metric.output) continue;
    writeValueOutput(workbook, sheets, metric.output, metric.name, reportData.values.get(metric.id)?.rows ?? [], {}, metric.precision);
  }
  for (const calculation of report.calculations) {
    if (!calculation.output) continue;
    writeValueOutput(workbook, sheets, calculation.output, calculation.name, reportData.values.get(calculation.id)?.rows ?? [], {}, calculation.precision);
  }
  for (const formula of report.workbook.formulas) {
    const sheet = sheets.get(formula.sheet);
    if (!sheet) throw new Error(`Formula ${formula.id} refers to missing template sheet ${formula.sheet}.`);
    assignValue(workbook, sheet, formula.labelCell, formula.label);
    assignValue(workbook, sheet, formula.valueCell, { formula: formula.formula });
  }
}

export async function buildReportWorkbookV2({ report, reportData, period, runId, fileName, templateRoot, trigger }) {
  const context = contextValues({ report, period, runId, fileName, trigger });
  const values = { values: reportData, context };
  let workbook;
  let sheets;
  if (report.report.generationModel === 'JSON_WORKBOOK') {
    ({ workbook, sheets } = await writeJsonSheets(report, values, templateRoot));
  } else {
    ({ workbook, sheets } = await loadTemplateWorkbook(report, templateRoot));
    writeTemplateMappings(workbook, sheets, report, values);
  }
  for (const [key, target] of Object.entries(report.workbook.metadata)) {
    const sheet = sheets.get(target.sheet) ?? getSheet(workbook, target.sheet);
    if (!sheet) throw new Error(`Metadata target refers to missing sheet ${target.sheet}.`);
    const contextKey = key === 'periodStart' ? 'period.start' : key === 'periodEnd' ? 'period.end' : 'generatedAt';
    assignValue(workbook, sheet, target.cell, context[contextKey]);
  }
  addWorkbookCharts(workbook, sheets, report, reportData);
  return workbookToBytes(workbook);
}
