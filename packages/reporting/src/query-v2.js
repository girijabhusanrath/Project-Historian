const aggregateSql = Object.freeze({
  SUM: (value) => `SUM(${value})`,
  AVERAGE: (value) => `AVG(${value})`,
  LATEST: (value) => `(ARRAY_AGG(${value} ORDER BY time DESC) FILTER (WHERE ${value} IS NOT NULL))[1]`,
  OLDEST: (value) => `(ARRAY_AGG(${value} ORDER BY time ASC) FILTER (WHERE ${value} IS NOT NULL))[1]`,
  MINIMUM: (value) => `MIN(${value})`,
  MAXIMUM: (value) => `MAX(${value})`,
  VARIANCE: (value) => `VAR_SAMP(${value})`,
  STANDARD_DEVIATION: (value) => `STDDEV_SAMP(${value})`,
  DIFFERENCE: (value) => `(ARRAY_AGG(${value} ORDER BY time DESC) FILTER (WHERE ${value} IS NOT NULL))[1] - (ARRAY_AGG(${value} ORDER BY time ASC) FILTER (WHERE ${value} IS NOT NULL))[1]`,
  DERIVATIVE: (value) => `((ARRAY_AGG(${value} ORDER BY time DESC) FILTER (WHERE ${value} IS NOT NULL))[1]
    - (ARRAY_AGG(${value} ORDER BY time ASC) FILTER (WHERE ${value} IS NOT NULL))[1])
    / NULLIF(EXTRACT(EPOCH FROM ((ARRAY_AGG(time ORDER BY time DESC) FILTER (WHERE ${value} IS NOT NULL))[1]
    - (ARRAY_AGG(time ORDER BY time ASC) FILTER (WHERE ${value} IS NOT NULL))[1])), 0)`
});

function comparisonSql(condition, valueExpression, firstParameter) {
  if (!condition || condition.type === 'ALL') return `COUNT(${valueExpression})::double precision`;
  if (condition.type === 'COMPARE') {
    const symbols = { LT: '<', LTE: '<=', EQ: '=', GTE: '>=', GT: '>' };
    return `COUNT(${valueExpression}) FILTER (WHERE ${valueExpression} ${symbols[condition.operator]} $${firstParameter}::double precision)::double precision`;
  }
  const left = condition.lower.operator === 'GT' ? '>' : '>=';
  const right = condition.upper.operator === 'LT' ? '<' : '<=';
  return `COUNT(${valueExpression}) FILTER (WHERE ${valueExpression} ${left} $${firstParameter}::double precision AND ${valueExpression} ${right} $${firstParameter + 1}::double precision)::double precision`;
}

function valueExpression(node, alias = 'data') {
  return node.valueHandling.null === 'AS_ZERO' ? `COALESCE(${alias}.v_num, 0::double precision)` : `${alias}.v_num`;
}

function baseWhere(node, params, { startIndex, endIndex }) {
  const value = valueExpression(node, 'data');
  const conditions = [
    `data.device_node_id = $1::bigint`,
    `data.time >= $${startIndex}::timestamptz`,
    `data.time < $${endIndex}::timestamptz`
  ];
  if (node.valueHandling.null === 'IGNORE') conditions.push('data.v_num IS NOT NULL');
  if (node.valueHandling.zero === 'IGNORE') conditions.push(`${value} <> 0`);
  return conditions.join('\n       AND ');
}

function exclusiveBoundaryFilter(node, timeCondition) {
  const value = valueExpression(node, 'boundary_data');
  const conditions = [
    'boundary_data.device_node_id = $1::bigint',
    timeCondition
  ];
  if (node.valueHandling.null === 'IGNORE') conditions.push('boundary_data.v_num IS NOT NULL');
  if (node.valueHandling.zero === 'IGNORE') conditions.push(`${value} <> 0`);
  return conditions.join('\n         AND ');
}

function aggregateExpression(aggregation, value, firstParameter) {
  if (aggregation.type === 'COUNT') return comparisonSql(aggregation.countCondition, value, firstParameter);
  const expression = aggregateSql[aggregation.type];
  if (!expression) throw new Error(`Unsupported aggregation operation ${aggregation.type}.`);
  return expression(value);
}

function normalizeRows(rows, timezone) {
  return rows.map((row) => ({
    sampleTime: row.sample_time,
    value: row.value === null || row.value === undefined ? null : Number(row.value),
    timezone
  }));
}

function queryForAggregation({ node, aggregation, start, endExclusive, interval, maxRows }) {
  const value = valueExpression(node, 'data');
  const params = [node.deviceNodeId, start.toUTC().toISO(), endExclusive.toUTC().toISO()];
  const grouped = Boolean(interval);
  if (aggregation.type === 'EXCLUSIVE_DIFFERENCE') {
    const endFilter = exclusiveBoundaryFilter(node, grouped
      ? 'boundary_data.time >= buckets.bucket_start AND boundary_data.time < LEAST(buckets.bucket_start + $4::interval, $3::timestamptz)'
      : 'boundary_data.time >= $2::timestamptz AND boundary_data.time < $3::timestamptz');
    const startFilter = exclusiveBoundaryFilter(node, grouped
      ? 'boundary_data.time < buckets.bucket_start'
      : 'boundary_data.time < $2::timestamptz');
    if (grouped) {
      params.push(`${interval.value} ${interval.unit}`, maxRows + 1);
      const sql = `WITH buckets AS (
         SELECT generate_series($2::timestamptz, $3::timestamptz - INTERVAL '1 microsecond', $4::interval) AS bucket_start
       )
       SELECT LEAST(buckets.bucket_start + $4::interval, $3::timestamptz) AS sample_time,
              (SELECT ${valueExpression(node, 'boundary_data')}
               FROM opc_node_data boundary_data
               WHERE ${endFilter}
               ORDER BY boundary_data.time DESC
               LIMIT 1)
              -
              (SELECT ${valueExpression(node, 'boundary_data')}
               FROM opc_node_data boundary_data
               WHERE ${startFilter}
               ORDER BY boundary_data.time DESC
               LIMIT 1) AS value
       FROM buckets
       ORDER BY buckets.bucket_start ASC
       LIMIT $5`;
      return { sql, params };
    }
    params.push(maxRows + 1);
    const sql = `SELECT $2::timestamptz AS sample_time,
            (SELECT ${valueExpression(node, 'boundary_data')}
             FROM opc_node_data boundary_data
             WHERE ${endFilter}
             ORDER BY boundary_data.time DESC
             LIMIT 1)
            -
            (SELECT ${valueExpression(node, 'boundary_data')}
             FROM opc_node_data boundary_data
             WHERE ${startFilter}
             ORDER BY boundary_data.time DESC
             LIMIT 1) AS value
       LIMIT $4`;
    return { sql, params };
  }
  let bucketCte = '';
  let bucketSelect;
  let grouping = '';
  let limitPosition;
  if (grouped) {
    params.push(`${interval.value} ${interval.unit}`);
    bucketSelect = `time_bucket($4::interval, data.time, $2::timestamptz)`;
    bucketCte = `WITH buckets AS (
       SELECT generate_series($2::timestamptz, $3::timestamptz - INTERVAL '1 microsecond', $4::interval) AS bucket_start
     ), aggregated AS (`;
    grouping = `GROUP BY ${bucketSelect}`;
    limitPosition = 5;
  } else {
    bucketSelect = '$2::timestamptz';
    limitPosition = 4;
  }
  const aggregate = aggregateExpression(aggregation, value, grouped ? 5 : 4);
  if (aggregation.type === 'COUNT') {
    const condition = aggregation.countCondition;
    if (condition?.type === 'COMPARE') params.push(condition.value);
    if (condition?.type === 'BETWEEN') params.push(condition.lower.value, condition.upper.value);
    limitPosition = params.length + 1;
  }
  params.push(maxRows + 1);
  const where = baseWhere(node, params, { startIndex: 2, endIndex: 3 });
  const sql = grouped
    ? `${bucketCte}
       SELECT ${bucketSelect} AS sample_time, ${aggregate} AS value
       FROM opc_node_data data
       WHERE ${where}
       ${grouping}
     )
     SELECT LEAST(buckets.bucket_start + $4::interval, $3::timestamptz) AS sample_time,
            aggregated.value
     FROM buckets
     LEFT JOIN aggregated ON aggregated.sample_time = buckets.bucket_start
     ORDER BY buckets.bucket_start ASC
     LIMIT $${limitPosition}`
    : `SELECT $2::timestamptz AS sample_time, ${aggregate} AS value
       FROM opc_node_data data
       WHERE ${where}
       LIMIT $${limitPosition}`;
  return { sql, params };
}

async function queryOne(pool, { node, aggregation, start, endExclusive, interval, maxRows, timezone, timeoutMs }) {
  const { sql, params } = queryForAggregation({ node, aggregation, start, endExclusive, interval, maxRows });
  const { rows } = await pool.query({ text: sql, values: params, query_timeout: timeoutMs });
  if (rows.length > maxRows) throw new Error(`Query exceeded REPORT_MAX_ROWS (${maxRows}).`);
  return normalizeRows(rows, timezone);
}

function arithmetic(left, operation, right, onZeroDivision) {
  if (left === null || left === undefined || right === null || right === undefined) return null;
  if (operation === 'ADD') return left + right;
  if (operation === 'SUBTRACT') return left - right;
  if (operation === 'MULTIPLY') return left * right;
  if (operation === 'DIVIDE') {
    if (right === 0) {
      if (onZeroDivision === 'ERROR') throw new Error('Calculation division by zero.');
      return onZeroDivision === 'ZERO' ? 0 : null;
    }
    return left / right;
  }
  if (operation === 'AVERAGE') return (left + right) / 2;
  if (operation === 'MINIMUM') return Math.min(left, right);
  if (operation === 'MAXIMUM') return Math.max(left, right);
  if (operation === 'PERCENTAGE') return right === 0 ? null : (left / right) * 100;
  throw new Error(`Unsupported binary calculation ${operation}.`);
}

function round(value, precision) {
  if (value === null || value === undefined) return null;
  const scale = 10 ** precision;
  return Math.round((value + Number.EPSILON) * scale) / scale;
}

export async function queryReportMetrics(pool, report, period, { maxRows = 100000 } = {}) {
  const nodes = new Map(report.nodes.map((node) => [node.id, node]));
  const result = new Map();
  for (const metric of report.metrics) {
    const node = nodes.get(metric.nodeRef);
    if (!node) throw new Error(`Metric ${metric.id} refers to missing node ${metric.nodeRef}.`);
    if (node.dataType !== 'NUMBER') throw new Error(`Metric ${metric.id} uses a non-numeric node.`);
    const interval = metric.sampling.type === 'INTERVAL' ? metric.sampling.interval : null;
    const rows = await queryOne(pool, {
      node,
      aggregation: metric.aggregation,
      start: period.start,
      endExclusive: period.endExclusive,
      interval,
      maxRows,
      timeoutMs: report.dataSource.queryTimeoutMs,
      timezone: report.trigger.timezone
    });
    if (metric.output.type === 'TABLE' && rows.length > metric.output.maximumRows) {
      throw new Error(`Metric ${metric.id} exceeded configured maximumRows ${metric.output.maximumRows}.`);
    }
    result.set(metric.id, { definition: metric, rows });
  }

  const calculationById = new Map(report.calculations.map((calculation) => [calculation.id, calculation]));
  const calculationOrder = [];
  const ordered = new Set();
  function orderCalculation(calculation) {
    if (ordered.has(calculation.id)) return;
    for (const input of calculation.inputs) {
      if (input.type === 'CALCULATION' && calculationById.has(input.ref)) orderCalculation(calculationById.get(input.ref));
    }
    ordered.add(calculation.id);
    calculationOrder.push(calculation);
  }
  for (const calculation of report.calculations) orderCalculation(calculation);

  for (const calculation of calculationOrder) {
    const inputs = calculation.inputs.map((input) => {
      if (input.type === 'NUMBER') return { value: input.value, rows: null };
      if (input.type === 'METRIC') return result.get(input.ref);
      if (input.type === 'CALCULATION') return result.get(input.ref);
      if (input.type === 'CELL') return { cellReference: input.reference, rows: null };
      throw new Error(`Unsupported calculation input ${input.type}.`);
    });
    if (inputs.some((input) => !input)) throw new Error(`Calculation ${calculation.id} has an unresolved input.`);
    if (calculation.operation === 'ABSOLUTE' || calculation.operation === 'ROUND') {
      const source = inputs[0];
      const sourceRows = source.rows ?? [{ sampleTime: period.start.toUTC().toISO(), value: source.value }];
      const rows = sourceRows.map((row) => ({
        ...row,
        value: row.value === null ? null : round(
          calculation.operation === 'ABSOLUTE' ? Math.abs(row.value) : row.value,
          calculation.precision
        )
      }));
      result.set(calculation.id, { definition: calculation, rows });
      continue;
    }
    const [left, right] = inputs;
    if (left.cellReference || right.cellReference) {
      const value = left.rows?.[0]?.value ?? right.rows?.[0]?.value ?? null;
      const operand = left.cellReference ? left.cellReference : right.cellReference;
      const operator = { ADD: '+', SUBTRACT: '-', MULTIPLY: '*', DIVIDE: '/' }[calculation.operation];
      if (!operator) throw new Error(`Cell operands do not support ${calculation.operation}.`);
      const rows = value === null ? [{ sampleTime: period.start.toUTC().toISO(), value: null }] : [{
        sampleTime: period.start.toUTC().toISO(),
        value,
        excelFormula: `=${value}${operator}${operand}`
      }];
      result.set(calculation.id, { definition: calculation, rows });
      continue;
    }
    const leftRows = left.rows;
    const rightRows = right.rows;
    let rows;
    if (leftRows && !rightRows) {
      rows = leftRows.map((row) => ({ ...row, value: round(arithmetic(row.value, calculation.operation, right.value, calculation.onZeroDivision), calculation.precision) }));
    } else if (!leftRows && rightRows) {
      rows = rightRows.map((row) => ({ ...row, value: round(arithmetic(left.value, calculation.operation, row.value, calculation.onZeroDivision), calculation.precision) }));
    } else {
      const leftValues = leftRows ?? [{ sampleTime: period.start.toUTC().toISO(), value: left.value }];
      const rightValues = rightRows ?? [{ sampleTime: period.start.toUTC().toISO(), value: right.value }];
      const rightByTime = new Map(rightValues.map((row) => [new Date(row.sampleTime).toISOString(), row.value]));
      rows = leftValues.map((row) => ({
        ...row,
        value: round(arithmetic(row.value, calculation.operation, rightByTime.get(new Date(row.sampleTime).toISOString()), calculation.onZeroDivision), calculation.precision)
      }));
    }
    result.set(calculation.id, { definition: calculation, rows });
  }

  for (const chart of report.workbook.charts) {
    const node = nodes.get(chart.nodeRef);
    const rows = await queryOne(pool, {
      node,
      aggregation: chart.aggregation,
      start: period.start,
      endExclusive: period.endExclusive,
      interval: chart.interval,
      maxRows,
      timeoutMs: report.dataSource.queryTimeoutMs,
      timezone: report.trigger.timezone
    });
    result.set(`chart:${chart.id}`, { definition: chart, rows });
  }
  return result;
}

export function calculateNumericSeries(rows, operator, operand) {
  return rows.map((row) => ({ ...row, value: row.value === null ? null : arithmetic(row.value, operator, operand, 'NULL') }));
}
