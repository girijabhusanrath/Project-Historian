import { z } from 'zod';
import { AppError } from '@historian/shared';
import { parseRequest, requireSession } from './helpers.js';

const plantParamsSchema = z.object({ plantName: z.string().trim().min(1).max(200) });
const deviceParamsSchema = plantParamsSchema.extend({
  deviceName: z.string().trim().min(1).max(200)
});
const parameterQuerySchema = z.object({ deviceName: z.string().trim().min(1).max(200).optional() });

export async function registerCatalogRoutes(app, { catalogRepository, sessionService }) {
  app.get('/api/v1/plants', async (request) => {
    const session = await requireSession(request, sessionService);
    const plants = await catalogRepository.listPlants();
    return {
      plants: plants.map((plant) => ({
        ...plant,
        allowed: session.accessTabs.includes(plant.plantName)
      }))
    };
  });

  app.get('/api/v1/plants/:plantName/devices', async (request) => {
    const session = await requireSession(request, sessionService);
    const { plantName } = parseRequest(plantParamsSchema, request.params);
    sessionService.assertPlantAccess(session, plantName);
    const devices = await catalogRepository.listDevices(plantName);
    if (!devices.length)
      throw new AppError('Configured plant was not found.', {
        statusCode: 404,
        code: 'PLANT_NOT_FOUND'
      });
    return { plantName, devices };
  });

  app.get('/api/v1/plants/:plantName/parameters', async (request) => {
    const session = await requireSession(request, sessionService);
    const { plantName } = parseRequest(plantParamsSchema, request.params);
    const { deviceName } = parseRequest(parameterQuerySchema, request.query);
    sessionService.assertPlantAccess(session, plantName);
    return { plantName, parameters: await catalogRepository.listParameters(plantName, deviceName) };
  });

  app.get('/api/v1/plants/:plantName/devices/:deviceName/parameters', async (request) => {
    const session = await requireSession(request, sessionService);
    const { plantName, deviceName } = parseRequest(deviceParamsSchema, request.params);
    sessionService.assertPlantAccess(session, plantName);
    return {
      plantName,
      deviceName,
      parameters: await catalogRepository.listParameters(plantName, deviceName)
    };
  });
}
