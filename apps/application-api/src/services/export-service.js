import ExcelJS from 'exceljs';
import { stringify } from 'csv-stringify/sync';

function excelColumnLabel(columnNumber) {
  let value = columnNumber;
  let label = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    label = String.fromCharCode(65 + remainder) + label;
    value = Math.floor((value - 1) / 26);
  }
  return label;
}

export function sendCsv(reply, fileName, columns, rows) {
  const csv = stringify(rows, { header: true, columns });
  reply.header('Content-Type', 'text/csv; charset=utf-8');
  reply.header('Content-Disposition', `attachment; filename="${fileName}.csv"`);
  return reply.send(csv);
}

export async function sendXlsx(reply, fileName, worksheetName, columns, rows) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Central Historian';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(worksheetName);
  sheet.columns = columns.map((column) => ({
    header: column.header,
    key: column.key,
    width: column.width ?? 20
  }));
  for (const row of rows) sheet.addRow(row);
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: 'A1', to: `${excelColumnLabel(columns.length)}1` };

  const buffer = await workbook.xlsx.writeBuffer();
  reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  reply.header('Content-Disposition', `attachment; filename="${fileName}.xlsx"`);
  return reply.send(buffer);
}
