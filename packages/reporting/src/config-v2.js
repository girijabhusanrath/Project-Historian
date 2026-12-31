import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, resolve, sep } from 'node:path';
import { DateTime } from 'luxon';

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, validateFormats: true });
addFormats(ajv);
const schemaUrl = new URL('../schemas/report-config.schema.json', import.meta.url);
const schema = JSON.parse(await readFile(schemaUrl, 'utf8'));
const validateShape = ajv.compile(schema);

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function addressToIndex(address) {
  const match = /^([A-Z]+)(\d+)$/.exec(address);
  if (!match) return null;
  let column = 0;
  for (const character of match[1]) column = column * 26 + character.charCodeAt(0) - 64;
  return { row: Number(match[2]), column };
}

function findFormulaReferences(formula) {
  return [...formula.matchAll(/(?:^|[^A-Z0-9])([A-Z]{1,3}[1-9]\d*)/gi)].map((match) =>
    match[1].toUpperCase()
  );
}

function businessErrors(report) {
  const errors = [];
  const fail = (path, message) => errors.push({ path, message });
  const unique = (items, path) => {
    const seen = new Set();
    for (const [index, item] of items.entries()) {
      if (seen.has(item.id)) fail(`${path}/${index}/id`, `Duplicate ID ${item.id}.`);
      seen.add(item.id);
    }
    return seen;
  };
  const nodesById = new Map(report.nodes.map((node) => [node.id, node]));
  const metricIds = unique(report.metrics, '/metrics');
  const calculationIds = unique(report.calculations, '/calculations');
  unique(report.nodes, '/nodes');
  const nodeNumbers = new Set();

  for (const [index, node] of report.nodes.entries()) {
    if (nodeNumbers.has(node.deviceNodeId)) {
      fail(`/nodes/${index}/deviceNodeId`, `deviceNodeId ${node.deviceNodeId} is defined more than once; shared nodes must have one definition.`);
    }
    nodeNumbers.add(node.deviceNodeId);
    if (node.valueHandling.null === 'AS_ZERO' && node.dataType !== 'NUMBER') {
      fail(`/nodes/${index}/valueHandling/null`, 'AS_ZERO is valid only for NUMBER nodes.');
    }
  }

  const outputs = new Set();
  for (const [index, metric] of report.metrics.entries()) {
    if (!nodesById.has(metric.nodeRef)) {
      fail(`/metrics/${index}/nodeRef`, `Unknown node reference ${metric.nodeRef}.`);
    }
    if (metric.aggregation.type === 'COUNT' && !metric.aggregation.countCondition) {
      fail(`/metrics/${index}/aggregation/countCondition`, 'COUNT requires an explicit condition.');
    }
    if (metric.aggregation.type !== 'COUNT' && metric.aggregation.countCondition) {
      fail(`/metrics/${index}/aggregation/countCondition`, 'Only COUNT accepts a count condition.');
    }
    const condition = metric.aggregation.countCondition;
    if (
      condition?.type === 'BETWEEN' &&
      condition.lower.value > condition.upper.value
    ) {
      fail(`/metrics/${index}/aggregation/countCondition`, 'BETWEEN lower value cannot exceed upper value.');
    }
    if (metric.aggregation.type === 'COUNT' && nodesById.get(metric.nodeRef)?.dataType !== 'NUMBER') {
      fail(`/metrics/${index}/aggregation/type`, 'COUNT comparisons require a NUMBER node.');
    }
    if (nodesById.has(metric.nodeRef) && nodesById.get(metric.nodeRef).dataType !== 'NUMBER') {
      fail(`/metrics/${index}/nodeRef`, 'Numeric metrics require a NUMBER node.');
    }
    if (metric.sampling.type === 'INTERVAL' && metric.output.type === 'CELL') {
      fail(`/metrics/${index}/output`, 'Interval sampling requires a TABLE output.');
    }
    const outputCells =
      metric.output.type === 'CELL'
        ? [metric.output.labelCell, metric.output.valueCell]
        : [metric.output.startCell];
    for (const cell of outputCells) {
      const key = `${metric.output.sheet}!${cell}`;
      if (outputs.has(key)) fail(`/metrics/${index}/output`, `Output cell ${key} is reused.`);
      outputs.add(key);
    }
  }

  const chartNodes = new Set();
  for (const [index, chart] of report.workbook.charts.entries()) {
    const node = nodesById.get(chart.nodeRef);
    if (!node) fail(`/workbook/charts/${index}/nodeRef`, `Unknown node reference ${chart.nodeRef}.`);
    else if (node.dataType !== 'NUMBER') {
      fail(`/workbook/charts/${index}/nodeRef`, 'Numeric charts require a NUMBER node.');
    }
    if (chartNodes.has(chart.nodeRef)) {
      fail(`/workbook/charts/${index}/nodeRef`, 'A report can define only one chart per node.');
    }
    chartNodes.add(chart.nodeRef);
    if (chart.aggregation.type === 'COUNT' && !chart.aggregation.countCondition) {
      fail(`/workbook/charts/${index}/aggregation/countCondition`, 'Chart COUNT requires an explicit condition.');
    }
    if (chart.aggregation.type !== 'COUNT' && chart.aggregation.countCondition) {
      fail(`/workbook/charts/${index}/aggregation/countCondition`, 'Only chart COUNT accepts a count condition.');
    }
    if (
      chart.aggregation.countCondition?.type === 'BETWEEN' &&
      chart.aggregation.countCondition.lower.value > chart.aggregation.countCondition.upper.value
    ) {
      fail(`/workbook/charts/${index}/aggregation/countCondition`, 'BETWEEN lower value cannot exceed upper value.');
    }
  }

  const dependencyMap = new Map();
  for (const [index, calculation] of report.calculations.entries()) {
    const dependencies = [];
    for (const [inputIndex, input] of calculation.inputs.entries()) {
      if (input.type === 'METRIC' && !metricIds.has(input.ref)) {
        fail(`/calculations/${index}/inputs/${inputIndex}`, `Unknown metric ${input.ref}.`);
      }
      if (input.type === 'CALCULATION') {
        if (!calculationIds.has(input.ref)) {
          fail(`/calculations/${index}/inputs/${inputIndex}`, `Unknown calculation ${input.ref}.`);
        } else dependencies.push(input.ref);
      }
      if (input.type === 'CELL' && report.report.generationModel !== 'JSON_WORKBOOK') {
        fail(`/calculations/${index}/inputs/${inputIndex}`, 'CELL operands are available only in JSON_WORKBOOK reports.');
      }
    }
    const expectedInputs = ['ABSOLUTE', 'ROUND'].includes(calculation.operation) ? 1 : 2;
    if (calculation.inputs.length !== expectedInputs) {
      fail(`/calculations/${index}/inputs`, `${calculation.operation} requires ${expectedInputs} input(s).`);
    }
    dependencyMap.set(calculation.id, dependencies);
  }

  const active = new Set();
  const visited = new Set();
  function visit(id) {
    if (active.has(id)) return true;
    if (visited.has(id)) return false;
    active.add(id);
    for (const dependency of dependencyMap.get(id) ?? []) if (visit(dependency)) return true;
    active.delete(id);
    visited.add(id);
    return false;
  }
  for (const id of calculationIds) {
    if (visit(id)) {
      fail('/calculations', `Circular calculation dependency involving ${id}.`);
      break;
    }
  }

  const formulas = report.workbook.formulas ?? [];
  const formulaCells = new Map(formulas.map((formula) => [`${formula.sheet}!${formula.valueCell}`, formula]));
  const formulaVisiting = new Set();
  const formulaVisited = new Set();
  function visitFormula(key) {
    if (formulaVisiting.has(key)) return true;
    if (formulaVisited.has(key)) return false;
    formulaVisiting.add(key);
    const formula = formulaCells.get(key);
    for (const reference of findFormulaReferences(formula?.formula ?? '')) {
      const next = `${formula.sheet}!${reference}`;
      if (formulaCells.has(next) && visitFormula(next)) return true;
    }
    formulaVisiting.delete(key);
    formulaVisited.add(key);
    return false;
  }
  for (const key of formulaCells.keys()) {
    if (visitFormula(key)) {
      fail('/workbook/formulas', `Circular spreadsheet formula reference involving ${key}.`);
      break;
    }
  }

  if (report.trigger.type === 'TIME_INTERVAL') {
    const start = DateTime.fromISO(report.trigger.startAt, { zone: report.trigger.timezone });
    if (!start.isValid) fail('/trigger/startAt', 'Invalid local schedule anchor.');
    if (report.trigger.cycleMode === 'DAILY_ANCHORED') {
      const { value, unit } = report.trigger.interval;
      if (!['second', 'minute', 'hour'].includes(unit)) {
        fail('/trigger/cycleMode', 'DAILY_ANCHORED supports second, minute, and hour intervals only.');
      }
      const seconds = { second: 1, minute: 60, hour: 3600 }[unit] * value;
      if (seconds > 86400) fail('/trigger/interval', 'DAILY_ANCHORED interval cannot exceed one day.');
    }
  } else if (!nodesById.has(report.trigger.nodeRef)) {
    fail('/trigger/nodeRef', `Unknown trigger node ${report.trigger.nodeRef}.`);
  }
  if (report.email.attachment?.required && !report.email.attachment.enabled) {
    fail('/email/attachment', 'A required attachment must also be enabled.');
  }

  for (const [index, metric] of report.metrics.entries()) {
    if (metric.output.type === 'TABLE' && metric.sampling.type !== 'INTERVAL' && metric.output.maximumRows === undefined) {
      fail(`/metrics/${index}/output/maximumRows`, 'TABLE outputs require a maximumRows limit.');
    }
  }

  const filename = report.output.filename;
  if (!filename.includes('{{period.startCompact}}') || !filename.includes('{{period.endCompact}}')) {
    fail('/output/filename', 'Filename must include compact period start and end.');
  }
  if (!filename.includes('{{run.id}}')) fail('/output/filename', 'Filename must include {{run.id}}.');
  if (isAbsolute(report.output.directory) || report.output.directory.split(/[\\/]/).includes('..')) {
    fail('/output/directory', 'Output directory must be relative and cannot traverse parent directories.');
  }
  if (report.report.generationModel === 'EXCEL_TEMPLATE') {
    const requiredSheets = report.template.validation.requiredSheets;
    if (new Set(requiredSheets.map((name) => name.toLowerCase())).size !== requiredSheets.length) {
      fail('/template/validation/requiredSheets', 'Required template sheet names must be unique, ignoring case.');
    }
    const requiredCells = report.template.validation.requiredCells.map((item) => `${item.sheet.toLowerCase()}!${item.cell}`);
    if (new Set(requiredCells).size !== requiredCells.length) {
      fail('/template/validation/requiredCells', 'Required template cells must be unique.');
    }
    const normalized = report.template.file.replaceAll('\\', '/');
    if (normalized.split('/').includes('..') || normalized.startsWith('/')) {
      fail('/template/file', 'Template path must stay under the configured template root.');
    }
  }

  const declaredSheets = report.report.generationModel === 'JSON_WORKBOOK'
    ? (report.workbook.sheets ?? []).map((sheet) => sheet.name)
    : (report.template.validation.requiredSheets ?? []);
  const checkSheet = (sheet, path) => {
    if (!declaredSheets.includes(sheet)) fail(path, `Unknown workbook sheet ${sheet}.`);
  };
  if (declaredSheets.some((name) => name.toLowerCase() === '__report_chart_data')) {
    fail('/workbook/sheets', '__report_chart_data is a reserved chart data sheet name.');
  }
  for (const [key, target] of Object.entries(report.workbook.metadata)) checkSheet(target.sheet, `/workbook/metadata/${key}/sheet`);
  for (const [index, chart] of report.workbook.charts.entries()) checkSheet(chart.sheet, `/workbook/charts/${index}/sheet`);
  for (const [index, formula] of (report.workbook.formulas ?? []).entries()) checkSheet(formula.sheet, `/workbook/formulas/${index}/sheet`);
  for (const [index, mapping] of (report.workbook.mappings ?? []).entries()) checkSheet(mapping.target.sheet, `/workbook/mappings/${index}/target/sheet`);
  for (const [index, calculation] of report.calculations.entries()) {
    if (calculation.output) checkSheet(calculation.output.sheet, `/calculations/${index}/output/sheet`);
  }

  const knownMetrics = new Set(metricIds);
  const knownCalculations = new Set(calculationIds);
  function checkValueReference(value, path) {
    if (value.type === 'METRIC' && !knownMetrics.has(value.ref)) fail(path, `Unknown metric ${value.ref}.`);
    if (value.type === 'CALCULATION' && !knownCalculations.has(value.ref)) fail(path, `Unknown calculation ${value.ref}.`);
  }
  for (const [sheetIndex, sheet] of (report.workbook.sheets ?? []).entries()) {
    const sheetNames = (report.workbook.sheets ?? []).map((item) => item.name.toLowerCase());
    const orders = (report.workbook.sheets ?? []).map((item) => item.order);
    if (new Set(sheetNames).size !== sheetNames.length) fail('/workbook/sheets', 'Sheet names must be unique, ignoring case.');
    if (new Set(orders).size !== orders.length) fail('/workbook/sheets', 'Sheet order values must be unique.');
    const hasInvalidNameCharacter = [':', '\\', '/', '?', '*', '[', ']'].some((character) => sheet.name.includes(character));
    if (hasInvalidNameCharacter || sheet.name.startsWith("'") || sheet.name.endsWith("'") || sheet.name.toLowerCase() === 'history') {
      fail(`/workbook/sheets/${sheetIndex}/name`, `Invalid Excel worksheet name ${sheet.name}.`);
    }
    for (const [rowIndex, row] of (sheet.rows ?? []).entries()) {
      for (const [cell, definition] of Object.entries(row.cells)) {
        if (definition.value.type !== 'FORMULA') checkValueReference(definition.value, `/workbook/sheets/${sheetIndex}/rows/${rowIndex}/cells/${cell}`);
      }
    }
  }
  for (const [index, mapping] of (report.workbook.mappings ?? []).entries()) {
    if (mapping.source.type !== 'FORMULA') checkValueReference(mapping.source, `/workbook/mappings/${index}/source`);
  }

  return errors;
}

export function validateReportConfiguration(input) {
  const errors = [];
  if (!validateShape(input)) {
    for (const issue of validateShape.errors ?? []) {
      errors.push({ path: issue.instancePath || '/', message: issue.message ?? 'Invalid value.' });
    }
    return { valid: false, errors };
  }
  errors.push(...businessErrors(input));
  return { valid: errors.length === 0, errors };
}

export function hashReportConfiguration(report) {
  return createHash('sha256').update(stableStringify(report)).digest('hex');
}

export async function readReportConfiguration(filePath) {
  const absolutePath = resolve(filePath);
  const parsed = JSON.parse(await readFile(absolutePath, 'utf8'));
  const result = validateReportConfiguration(parsed);
  if (!result.valid) {
    const detail = result.errors.map((item) => `${item.path}: ${item.message}`).join('\n');
    throw new Error(`Invalid report configuration ${basename(absolutePath)}:\n${detail}`);
  }
  return {
    config: parsed,
    sourcePath: absolutePath,
    configHash: hashReportConfiguration(parsed)
  };
}

export async function discoverReportConfigurationFiles(directory) {
  const absoluteDirectory = resolve(directory);
  const entries = await readdir(absoluteDirectory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === '.json')
    .map((entry) => resolve(absoluteDirectory, entry.name))
    .sort((left, right) => left.localeCompare(right));
}

export function resolveUnderRoot(root, relativePath) {
  const absoluteRoot = resolve(root);
  const absolutePath = resolve(absoluteRoot, relativePath);
  if (absolutePath !== absoluteRoot && !absolutePath.startsWith(`${absoluteRoot}${sep}`)) {
    throw new Error('Configured path escapes its allowed root.');
  }
  return absolutePath;
}

export function workbookCellIndex(address) {
  return addressToIndex(address);
}
