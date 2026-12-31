const OPERATION_SQL = Object.freeze({
  sum: 'SUM(data.v_num)',
  average: 'AVG(data.v_num)',
  latest:
    '(ARRAY_AGG(data.v_num ORDER BY data.time DESC) FILTER (WHERE data.v_num IS NOT NULL))[1]',
  oldest: '(ARRAY_AGG(data.v_num ORDER BY data.time ASC) FILTER (WHERE data.v_num IS NOT NULL))[1]',
  minimum: 'MIN(data.v_num)',
  maximum: 'MAX(data.v_num)',
  variance: 'VAR_SAMP(data.v_num)',
  standardDeviation: 'STDDEV_SAMP(data.v_num)',
  count: 'COUNT(data.v_num)::double precision',
  derivative: `((ARRAY_AGG(data.v_num ORDER BY data.time DESC) FILTER (WHERE data.v_num IS NOT NULL))[1]
    - (ARRAY_AGG(data.v_num ORDER BY data.time ASC) FILTER (WHERE data.v_num IS NOT NULL))[1])
    / NULLIF(EXTRACT(EPOCH FROM ((ARRAY_AGG(data.time ORDER BY data.time DESC) FILTER (WHERE data.v_num IS NOT NULL))[1]
    - (ARRAY_AGG(data.time ORDER BY data.time ASC) FILTER (WHERE data.v_num IS NOT NULL))[1])), 0)`,
  difference: `(ARRAY_AGG(data.v_num ORDER BY data.time DESC) FILTER (WHERE data.v_num IS NOT NULL))[1]
    - (ARRAY_AGG(data.v_num ORDER BY data.time ASC) FILTER (WHERE data.v_num IS NOT NULL))[1]`
});

function arithmetic(left, type, right) {
  if (left === null || left === undefined || right === null || right === undefined) return null;
  if (type === 'add') return left + right;
  if (type === 'subtract') return left - right;
  if (type === 'multiply') return left * right;
  if (type === 'divide') return right === 0 ? null : left / right;
  return left;
}

function countSql(condition, params) {
  if (condition.type === 'none') return OPERATION_SQL.count;
  if (condition.type === 'between') {
    const low = params.length + 1;
    params.push(condition.minimum);
    const high = params.length + 1;
    params.push(condition.maximum);
    const [left, right] = condition.inclusive ? ['>=', '<='] : ['>', '<'];
    return `COUNT(data.v_num) FILTER (WHERE data.v_num ${left} $${low}::double precision AND data.v_num ${right} $${high}::double precision)::double precision`;
  }
  const symbols = { lt: '<', lte: '<=', eq: '=', gte: '>=', gt: '>' };
  const value = params.length + 1;
  params.push(condition.value);
  return `COUNT(data.v_num) FILTER (WHERE data.v_num ${symbols[condition.type]} $${value}::double precision)::double precision`;
}

async function queryParameter(pool, report, parameter, period, maxRows) {
  const isCustom = parameter.sampling.type === 'custom';
  const params = [
    report.plantName,
    parameter.deviceNodeId,
    period.start.toUTC().toISO(),
    period.end.toUTC().toISO()
  ];
  if (isCustom) params.push(parameter.sampling.interval);
  const aggregate =
    parameter.operation.type === 'count'
      ? countSql(parameter.operation.countCondition, params)
      : OPERATION_SQL[parameter.operation.type];
  const limitPosition = params.length + 1;
  params.push(maxRows + 1);
  const bucket = isCustom ? 'time_bucket($5::interval, data.time)' : '$3::timestamptz';
  const groupBy = isCustom ? `GROUP BY ${bucket}` : '';
  const { rows } = await pool.query(
    `SELECT ${bucket} AS sample_time, ${aggregate} AS value
     FROM opc_node_data data
     JOIN device_node dn ON dn.id = data.device_node_id
     JOIN plant_device pd ON pd.id = dn.device_id
     JOIN plant p ON p.id = pd.plant_id
     WHERE p.plant_name = $1
       AND dn.id = $2
       AND data.time >= $3::timestamptz
       AND data.time < $4::timestamptz
     ${groupBy}
     ORDER BY sample_time ASC
     LIMIT $${limitPosition}`,
    params
  );
  if (rows.length > maxRows) {
    throw new Error(
      `Report parameter ${parameter.id} exceeded REPORT_MAX_ROWS (${maxRows}). Increase sampling interval.`
    );
  }
  if (parameter.output.type === 'table' && rows.length > parameter.output.maximumRows) {
    throw new Error(
      `Report parameter ${parameter.id} produced ${rows.length} rows, exceeding its configured table maximumRows (${parameter.output.maximumRows}).`
    );
  }
  return rows.map((row) => ({
    sampleTime: row.sample_time,
    value: row.value === null ? null : Number(row.value)
  }));
}

function applyArithmetic(parameter, rows, earlierResults) {
  if (parameter.arithmetic.type === 'none') return rows;
  const { type, operand } = parameter.arithmetic;
  if (operand.type === 'number')
    return rows.map((row) => ({ ...row, value: arithmetic(row.value, type, operand.value) }));
  if (operand.type === 'cell') {
    if (rows.length !== 1)
      throw new Error(`Cell arithmetic for ${parameter.id} requires entire-range sampling.`);
    // Preserve the distinction between a missing aggregate and zero. Treating
    // NULL as 0 would make a report appear to contain a measured calculation
    // when this parameter had no data in the requested reporting window.
    if (rows[0].value === null || rows[0].value === undefined) return rows;
    return [
      {
        ...rows[0],
        excelFormula: `=${Number(rows[0].value)}${{ add: '+', subtract: '-', multiply: '*', divide: '/' }[type]}${operand.reference}`
      }
    ];
  }
  const prior = earlierResults.get(operand.outputId);
  if (!prior) throw new Error(`Earlier report output ${operand.outputId} was not calculated.`);
  const rightByTime = new Map(
    prior.rows.map((row) => [new Date(row.sampleTime).toISOString(), row.value])
  );
  return rows.map((row) => ({
    ...row,
    value: arithmetic(row.value, type, rightByTime.get(new Date(row.sampleTime).toISOString()))
  }));
}

/** Executes only parameterized TimescaleDB queries. No report JSON is interpolated into SQL identifiers. */
export async function queryReportData(pool, report, period, { maxRows = 100_000 } = {}) {
  const results = new Map();
  for (const parameter of report.parameters) {
    const rawRows = await queryParameter(pool, report, parameter, period, maxRows);
    const rows = applyArithmetic(parameter, rawRows, results);
    results.set(parameter.id, { parameter, rows });
  }
  return results;
}
