function mapReport(row) {
  return {
    id: Number(row.id),
    reportName: row.report_name,
    plantName: row.plant_name,
    definitionVersion: Number(row.definition_version),
    updatedAt: row.updated_at
  };
}

function mapParameter(row) {
  return {
    definitionId: String(row.id),
    parameterId: Number(row.device_node_id),
    deviceId: Number(row.device_id),
    deviceName: row.device_name,
    paramName: row.param_name,
    unit: row.unit,
    colour: row.colour,
    exportColumnName: row.export_column_name,
    sampleInterval: row.sample_interval,
    operation: row.aggregation_operation,
    comparisonOperator: row.comparison_operator,
    comparisonValue: row.comparison_value === null ? null : Number(row.comparison_value),
    arithmeticOperator: row.arithmetic_operator,
    operandType: row.operand_kind === 'none' ? undefined : row.operand_kind,
    operandValue: row.operand_constant === null ? undefined : Number(row.operand_constant),
    operandDefinitionId: row.operand_parameter_id === null ? undefined : String(row.operand_parameter_id)
  };
}

async function insertParameters(client, reportId, parameters) {
  const savedIdsByDefinitionId = new Map();
  for (const [index, parameter] of parameters.entries()) {
    const operandType = parameter.arithmeticOperator === 'none' ? 'none' : parameter.operandType;
    const operandParameterId =
      operandType === 'parameter' ? savedIdsByDefinitionId.get(parameter.operandDefinitionId) : null;
    const { rows } = await client.query(
      `INSERT INTO custom_report_parameter (
         custom_report_id, sequence_no, device_node_id, export_column_name,
         sample_interval, aggregation_operation, comparison_operator, comparison_value,
         arithmetic_operator, operand_kind, operand_constant, operand_parameter_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id`,
      [
        reportId,
        index + 1,
        parameter.parameterId,
        parameter.exportColumnName,
        parameter.sampleInterval,
        parameter.operation,
        parameter.comparisonOperator,
        parameter.comparisonOperator === 'none' ? null : parameter.comparisonValue,
        parameter.arithmeticOperator,
        operandType,
        operandType === 'constant' ? parameter.operandValue : null,
        operandParameterId
      ]
    );
    savedIdsByDefinitionId.set(parameter.definitionId, Number(rows[0].id));
  }
}

export class CustomReportRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async listForOwner(ownerUserName) {
    const { rows } = await this.pool.query(
      `SELECT cr.id, cr.report_name, cr.definition_version, cr.updated_at, p.plant_name
       FROM custom_report cr
       JOIN plant p ON p.id = cr.plant_id
       WHERE cr.owner_user_name = $1 AND cr.is_active = TRUE
       ORDER BY LOWER(cr.report_name), cr.id`,
      [ownerUserName]
    );
    return rows.map(mapReport);
  }

  async getForOwner(id, ownerUserName) {
    const { rows } = await this.pool.query(
      `SELECT cr.id, cr.report_name, cr.definition_version, cr.updated_at, p.plant_name
       FROM custom_report cr
       JOIN plant p ON p.id = cr.plant_id
       WHERE cr.id = $1 AND cr.owner_user_name = $2 AND cr.is_active = TRUE`,
      [id, ownerUserName]
    );
    if (!rows[0]) return null;
    const report = mapReport(rows[0]);
    const items = await this.pool.query(
      `SELECT
         item.device_node_id, item.export_column_name, item.sample_interval,
         item.aggregation_operation, item.comparison_operator, item.comparison_value,
         item.id, item.arithmetic_operator, item.operand_kind, item.operand_constant,
         item.operand_parameter_id,
         pd.id AS device_id, pd.device_name, dn.param_name, dn.unit, dn.colour
       FROM custom_report_parameter item
       JOIN device_node dn ON dn.id = item.device_node_id
       JOIN plant_device pd ON pd.id = dn.device_id
       WHERE item.custom_report_id = $1
       ORDER BY item.sequence_no`,
      [report.id]
    );
    return { ...report, parameters: items.rows.map(mapParameter) };
  }

  async create({ ownerUserName, reportName, plantName, parameters }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const duplicate = await client.query(
        `SELECT 1 FROM custom_report
         WHERE owner_user_name = $1 AND LOWER(report_name) = LOWER($2) AND is_active = TRUE`,
        [ownerUserName, reportName]
      );
      if (duplicate.rows[0]) {
        await client.query('ROLLBACK');
        return { conflict: true };
      }
      const created = await client.query(
        `INSERT INTO custom_report (report_name, owner_user_name, plant_id)
         SELECT $1, $2, id FROM plant WHERE plant_name = $3
         RETURNING id, definition_version`,
        [reportName, ownerUserName, plantName]
      );
      if (!created.rows[0]) {
        await client.query('ROLLBACK');
        return { plantMissing: true };
      }
      const reportId = Number(created.rows[0].id);
      await insertParameters(client, reportId, parameters);
      await client.query('COMMIT');
      return { id: reportId, definitionVersion: Number(created.rows[0].definition_version) };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async update({ id, ownerUserName, reportName, plantName, parameters }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT id FROM custom_report
         WHERE id = $1 AND owner_user_name = $2 AND is_active = TRUE FOR UPDATE`,
        [id, ownerUserName]
      );
      if (!existing.rows[0]) {
        await client.query('ROLLBACK');
        return null;
      }
      const duplicate = await client.query(
        `SELECT 1 FROM custom_report
         WHERE owner_user_name = $1 AND LOWER(report_name) = LOWER($2) AND id <> $3 AND is_active = TRUE`,
        [ownerUserName, reportName, id]
      );
      if (duplicate.rows[0]) {
        await client.query('ROLLBACK');
        return { conflict: true };
      }
      const updated = await client.query(
        `UPDATE custom_report cr
         SET report_name = $1,
             plant_id = (SELECT id FROM plant WHERE plant_name = $2),
             definition_version = definition_version + 1
         WHERE cr.id = $3
         RETURNING definition_version`,
        [reportName, plantName, id]
      );
      if (!updated.rows[0] || !updated.rows[0].definition_version) {
        await client.query('ROLLBACK');
        return { plantMissing: true };
      }
      await client.query('DELETE FROM custom_report_parameter WHERE custom_report_id = $1', [id]);
      await insertParameters(client, id, parameters);
      await client.query('COMMIT');
      return { id, definitionVersion: Number(updated.rows[0].definition_version) };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
