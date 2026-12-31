import { z } from 'zod';
import { parseRequest, requireSession } from './helpers.js';
import { sendCsv, sendXlsx } from '../services/export-service.js';

const activeQuerySchema = z.object({ plantName: z.string().trim().min(1).max(200).optional() });
const alertRecordSchema = z.object({
  plantName: z.string().trim().min(1).max(200).optional(),
  deviceName: z.string().trim().min(1).max(200).optional(),
  parameterIds: z.array(z.coerce.number().int().positive()).max(50_000).default([]),
  status: z.enum(['ACTIVE', 'RESOLVED']).optional(),
  alertLevel: z.enum(['HIGH_MAX', 'HIGH', 'LOW', 'LOW_MIN']).optional(),
  startTime: z.string().datetime({ offset: true }).optional(),
  endTime: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(10_000).default(500)
});
const exportFormatSchema = z.object({ format: z.enum(['csv', 'xlsx']) });

const ALERT_COLUMNS = [
  { key: 'time', header: 'Time', width: 28 },
  { key: 'plantName', header: 'Plant', width: 18 },
  { key: 'deviceName', header: 'Device', width: 22 },
  { key: 'paramName', header: 'Parameter', width: 30 },
  { key: 'unit', header: 'Unit', width: 12 },
  { key: 'alertLevel', header: 'Alert Level', width: 15 },
  { key: 'triggerValue', header: 'Trigger Value', width: 18 },
  { key: 'message', header: 'Message', width: 45 },
  { key: 'status', header: 'Status', width: 12 }
];

function exportRows(rows) {
  return rows.map((row) => ({ ...row, time: new Date(row.time).toISOString() }));
}

function allowedPlants(session, requestedPlantName) {
  return requestedPlantName ? [requestedPlantName] : session.accessTabs;
}

export async function registerAlertRoutes(app, { alertRepository, sessionService, config }) {
  app.get('/api/v1/alerts/active', async (request) => {
    const session = await requireSession(request, sessionService);
    const { plantName } = parseRequest(activeQuerySchema, request.query);
    if (plantName) sessionService.assertPlantAccess(session, plantName);
    return { alerts: await alertRepository.listActive(allowedPlants(session, plantName)) };
  });

  app.post('/api/v1/alerts/records', async (request) => {
    const session = await requireSession(request, sessionService);
    const input = parseRequest(alertRecordSchema, request.body);
    if (input.plantName) sessionService.assertPlantAccess(session, input.plantName);
    return {
      alerts: await alertRepository.listRecords({
        ...input,
        plantNames: allowedPlants(session, input.plantName)
      })
    };
  });

  app.post('/api/v1/exports/alerts', async (request, reply) => {
    const session = await requireSession(request, sessionService);
    sessionService.assertDownloadAccess(session);
    const input = {
      ...parseRequest(alertRecordSchema, request.body),
      ...parseRequest(exportFormatSchema, request.body)
    };
    if (input.plantName) sessionService.assertPlantAccess(session, input.plantName);
    const alerts = await alertRepository.listRecords({
      ...input,
      plantNames: allowedPlants(session, input.plantName),
      limit: config.EXPORT_MAX_ROWS
    });
    const rows = exportRows(alerts);
    const fileName = `alert-records-${new Date().toISOString().replaceAll(':', '-')}`;
    if (input.format === 'csv') return sendCsv(reply, fileName, ALERT_COLUMNS, rows);
    return sendXlsx(reply, fileName, 'alert-records', ALERT_COLUMNS, rows);
  });
}
