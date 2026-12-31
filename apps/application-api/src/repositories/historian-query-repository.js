const SAMPLE_INTERVALS = Object.freeze({ raw: null });

const CUSTOM_OPERATION_SQL = Object.freeze({
  // `none` is raw mode. device_node_id/time is unique, so MAX preserves that one reading
  // while still allowing it to share the grouped query with other requested operations.
  none: 'MAX(data.v_num)',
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
  derivative: `
    (
      (ARRAY_AGG(data.v_num ORDER BY data.time DESC) FILTER (WHERE data.v_num IS NOT NULL))[1]
      -
      (ARRAY_AGG(data.v_num ORDER BY data.time ASC) FILTER (WHERE data.v_num IS NOT NULL))[1]
    ) / NULLIF(
      EXTRACT(EPOCH FROM (
        (ARRAY_AGG(data.time ORDER BY data.time DESC) FILTER (WHERE data.v_num IS NOT NULL))[1]
        -
        (ARRAY_AGG(data.time ORDER BY data.time ASC) FILTER (WHERE data.v_num IS NOT NULL))[1]
      )),
      0
    )`,
  difference: `
    (ARRAY_AGG(data.v_num ORDER BY data.time DESC) FILTER (WHERE data.v_num IS NOT NULL))[1]
    -
    (ARRAY_AGG(data.v_num ORDER BY data.time ASC) FILTER (WHERE data.v_num IS NOT NULL))[1]
  `
});

const COMPARISON_SYMBOLS = Object.freeze({
  lt: '<',
  lte: '<=',
  eq: '=',
  gte: '>=',
  gt: '>'
});

const COLUMNS = `
  p.plant_name,
  pd.device_name,
  dn.id AS parameter_id,
  dn.param_name,
  dn.unit,
  dn.colour,
  data.v_num,
  data.v_bool,
  data.v_string
`;

const BASE_FROM = `
  FROM opc_node_data data
  JOIN device_node dn ON dn.id = data.device_node_id
  JOIN plant_device pd ON pd.id = dn.device_id
  JOIN plant p ON p.id = pd.plant_id
  WHERE p.plant_name = ANY($1::text[])
    AND (cardinality($2::bigint[]) = 0 OR dn.id = ANY($2::bigint[]))
    AND data.time >= $3::timestamptz
    AND data.time <= $4::timestamptz
`;

function mapRow(row) {
  return {
    plantName: row.plant_name,
    deviceName: row.device_name,
    parameterId: Number(row.parameter_id),
    paramName: row.param_name,
    unit: row.unit,
    colour: row.colour,
    sampleTime: row.sample_time,
    observedAt: row.observed_at,
    value: row.v_num ?? row.v_bool ?? row.v_string ?? null
  };
}

function intervalFrom(sampleInterval, { allowWholeRange = false } = {}) {
  if (sampleInterval === 'raw') return null;
  if (allowWholeRange && sampleInterval === 'whole range') return 'whole range';
  if (!/^[1-9]\d{0,5} (second|minute|hour|day|month)s?$/.test(sampleInterval)) {
    throw new Error('Unsupported sample interval');
  }
  return sampleInterval;
}

function finiteNumber(value) {
  return value === null || value === undefined ? null : Number(value);
}

export class HistorianQueryRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async querySeries({
    plantNames,
    parameterIds = [],
    startTime,
    endTime,
    sampleInterval,
    maxRows
  }) {
    const interval = intervalFrom(sampleInterval);

    const params = [plantNames, parameterIds, startTime, endTime];
    const query = interval
      ? `
        SELECT DISTINCT ON (dn.id, time_bucket($5::interval, data.time))
          time_bucket($5::interval, data.time) AS sample_time,
          data.time AS observed_at,
          ${COLUMNS}
        ${BASE_FROM}
        ORDER BY dn.id, time_bucket($5::interval, data.time), data.time DESC
        LIMIT $6
      `
      : `
        SELECT
          data.time AS sample_time,
          data.time AS observed_at,
          ${COLUMNS}
        ${BASE_FROM}
        ORDER BY data.time ASC, dn.id ASC
        LIMIT $5
      `;
    if (interval) params.push(interval);
    params.push(maxRows + 1);

    const { rows } = await this.pool.query(query, params);
    return { rows: rows.slice(0, maxRows).map(mapRow), truncated: rows.length > maxRows };
  }

  async queryCustomParameter({
    plantName,
    parameterId,
    startTime,
    endTime,
    sampleInterval,
    operation,
    comparisonOperator = 'none',
    comparisonValue = null,
    maxRows
  }) {
    const interval = intervalFrom(sampleInterval, { allowWholeRange: true });
    const wholeRange = interval === 'whole range';
    const comparisonSymbol = COMPARISON_SYMBOLS[comparisonOperator];
    const operationSql = comparisonSymbol ? null : CUSTOM_OPERATION_SQL[operation];
    if (comparisonSymbol && operation !== 'count') {
      throw new Error('Threshold comparisons are supported only for count operations');
    }
    if (!comparisonSymbol && !operationSql) throw new Error('Unsupported custom report operation');
    const usesInterval = Boolean(interval && !wholeRange);
    const bucket = usesInterval ? 'time_bucket($5::interval, data.time)' : 'data.time';
    const params = [plantName, parameterId, startTime, endTime];
    if (usesInterval) params.push(interval);
    const comparisonPosition = params.length + 1;
    if (comparisonSymbol) params.push(comparisonValue);
    const limitPosition = params.length + 1;
    params.push(maxRows + 1);
    const valueSql = comparisonSymbol
      ? `COUNT(data.v_num) FILTER (WHERE data.v_num ${comparisonSymbol} $${comparisonPosition}::double precision)::double precision`
      : operationSql;
    const sampleTime = wholeRange ? '$3::timestamptz' : bucket;
    const groupBy = wholeRange ? '' : `GROUP BY ${bucket}`;
    const { rows } = await this.pool.query(
      `
        SELECT
          ${sampleTime} AS sample_time,
          ${valueSql} AS value
        FROM opc_node_data data
        JOIN device_node dn ON dn.id = data.device_node_id
        JOIN plant_device pd ON pd.id = dn.device_id
        JOIN plant p ON p.id = pd.plant_id
        WHERE p.plant_name = $1
          AND dn.id = $2
          AND data.time >= $3::timestamptz
          AND data.time <= $4::timestamptz
        ${groupBy}
        ORDER BY sample_time ASC
        LIMIT $${limitPosition}
      `,
      params
    );
    return {
      rows: rows.slice(0, maxRows).map((row) => ({
        sampleTime: row.sample_time,
        value: finiteNumber(row.value)
      })),
      truncated: rows.length > maxRows
    };
  }

  async queryCustomParameterOperations({
    plantName,
    parameterId,
    startTime,
    endTime,
    sampleInterval,
    definitions,
    maxRows
  }) {
    const interval = intervalFrom(sampleInterval, { allowWholeRange: true });
    const wholeRange = interval === 'whole range';
    const usesInterval = Boolean(interval && !wholeRange);
    const bucket = usesInterval ? 'time_bucket($5::interval, data.time)' : 'data.time';
    const params = [plantName, parameterId, startTime, endTime];
    if (usesInterval) params.push(interval);
    const expressions = definitions.map((definition, index) => {
      const comparisonSymbol = COMPARISON_SYMBOLS[definition.comparisonOperator];
      if (comparisonSymbol) {
        if (definition.operation !== 'count') {
          throw new Error('Threshold comparisons are supported only for count operations');
        }
        const valuePosition = params.length + 1;
        params.push(definition.comparisonValue);
        return `COUNT(data.v_num) FILTER (WHERE data.v_num ${comparisonSymbol} $${valuePosition}::double precision)::double precision AS operation_${index}`;
      }
      const operationSql = CUSTOM_OPERATION_SQL[definition.operation];
      if (!operationSql) throw new Error('Unsupported custom report operation');
      return `${operationSql} AS operation_${index}`;
    });
    const limitPosition = params.length + 1;
    params.push(maxRows + 1);
    const sampleTime = wholeRange ? '$3::timestamptz' : bucket;
    const groupBy = wholeRange ? '' : `GROUP BY ${bucket}`;
    const { rows } = await this.pool.query(
      `
        SELECT ${sampleTime} AS sample_time, ${expressions.join(', ')}
        FROM opc_node_data data
        JOIN device_node dn ON dn.id = data.device_node_id
        JOIN plant_device pd ON pd.id = dn.device_id
        JOIN plant p ON p.id = pd.plant_id
        WHERE p.plant_name = $1
          AND dn.id = $2
          AND data.time >= $3::timestamptz
          AND data.time <= $4::timestamptz
        ${groupBy}
        ORDER BY sample_time ASC
        LIMIT $${limitPosition}
      `,
      params
    );
    return {
      rows: rows.slice(0, maxRows).map((row) => ({
        sampleTime: row.sample_time,
        values: definitions.map((_definition, index) => finiteNumber(row[`operation_${index}`]))
      })),
      truncated: rows.length > maxRows
    };
  }
}

export { SAMPLE_INTERVALS, CUSTOM_OPERATION_SQL };
