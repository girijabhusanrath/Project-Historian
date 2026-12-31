import ExcelJS from 'exceljs';
import { renderTemplate, templateValues } from './templates.js';

function applyStyle(cell, style = {}) {
  cell.font = {
    size: style.fontSize ?? 11,
    bold: style.bold ?? false,
    color: style.fontColor ? { argb: `FF${style.fontColor.slice(1)}` } : undefined
  };
  if (style.backgroundColor) {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: `FF${style.backgroundColor.slice(1)}` }
    };
  }
  if (style.horizontalAlignment || style.wrapText)
    cell.alignment = {
      horizontal: style.horizontalAlignment,
      vertical: 'middle',
      wrapText: style.wrapText ?? false
    };
  if (style.numberFormat) cell.numFmt = style.numberFormat;
  if (style.border && style.border !== 'none') {
    const side = { style: style.border, color: { argb: 'FF000000' } };
    cell.border = { top: side, right: side, bottom: side, left: side };
  }
}

function styleRange(sheet, range, style) {
  for (let row = range.from.row; row <= range.to.row; row += 1) {
    for (let column = range.from.column; column <= range.to.column; column += 1) {
      applyStyle(sheet.getCell(row, column), style);
    }
  }
}

function setResultCell(sheet, position, row, style) {
  const cell = sheet.getCell(position.row, position.column);
  cell.value = row.excelFormula ? { formula: row.excelFormula.slice(1) } : row.value;
  applyStyle(cell, style);
}

function writeParameter(sheet, result) {
  const { parameter, rows } = result;
  if (parameter.output.type === 'cell') {
    const [row = { value: null }] = rows;
    const label = sheet.getCell(parameter.output.labelCell.row, parameter.output.labelCell.column);
    label.value = parameter.parameterName;
    applyStyle(label, parameter.labelStyle);
    setResultCell(sheet, parameter.output.valueCell, row, parameter.valueStyle);
    return;
  }

  const { startCell, includeHeaders, valueHeader } = parameter.output;
  let rowNumber = startCell.row;
  if (includeHeaders) {
    const timeHeader = sheet.getCell(rowNumber, startCell.column);
    timeHeader.value = 'Sample Time';
    applyStyle(timeHeader, parameter.labelStyle);
    const valueCell = sheet.getCell(rowNumber, startCell.column + 1);
    valueCell.value = valueHeader;
    applyStyle(valueCell, parameter.labelStyle);
    rowNumber += 1;
  }
  for (const row of rows) {
    const timeCell = sheet.getCell(rowNumber, startCell.column);
    timeCell.value = new Date(row.sampleTime);
    timeCell.numFmt = 'dd-mmm-yyyy hh:mm:ss';
    applyStyle(timeCell, parameter.valueStyle);
    setResultCell(
      sheet,
      { row: rowNumber, column: startCell.column + 1 },
      row,
      parameter.valueStyle
    );
    rowNumber += 1;
  }
}

/** Builds the workbook in memory. The worker owns safe temporary/final file writing. */
export function buildReportWorkbook({ report, period, reportData, fileName }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Central Historian';
  workbook.created = new Date();
  workbook.properties.title = report.reportName;
  workbook.calcProperties.fullCalcOnLoad = true;
  workbook.calcProperties.forceFullCalc = true;
  const sheet = workbook.addWorksheet(report.workbook.sheetName);
  const values = templateValues({ report, period, fileName });

  for (const { column, width } of report.workbook.columnWidths)
    sheet.getColumn(column).width = width;

  for (const heading of report.workbook.headings) {
    const range = heading.range;
    sheet.mergeCells(range.from.row, range.from.column, range.to.row, range.to.column);
    const cell = sheet.getCell(range.from.row, range.from.column);
    cell.value = renderTemplate(heading.textTemplate, values);
    styleRange(sheet, range, heading.style);
  }
  for (const staticCell of report.workbook.staticCells) {
    styleRange(sheet, staticCell.range, staticCell.style);
    sheet.getCell(staticCell.range.from.row, staticCell.range.from.column).value = staticCell.value;
  }
  for (const parameter of report.parameters) writeParameter(sheet, reportData.get(parameter.id));
  for (const derived of report.derivedCells) {
    const label = sheet.getCell(derived.labelCell.row, derived.labelCell.column);
    label.value = derived.label;
    applyStyle(label, derived.labelStyle);
    const value = sheet.getCell(derived.valueCell.row, derived.valueCell.column);
    value.value = derived.formula ? { formula: derived.formula.slice(1) } : null;
    applyStyle(value, derived.valueStyle);
  }
  return workbook;
}
