import { AppError } from '@historian/shared';

function getToken(request) {
  const authorization = request.headers.authorization;
  if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
    return authorization.slice(7);
  }
  return request.cookies?.historian_token;
}

async function requireSession(request, sessionService) {
  return sessionService.authenticate(getToken(request));
}

function sendSocketError(socket, error) {
  socket.send(
    JSON.stringify({
      type: 'error',
      code: error.code ?? 'LIVE_CONNECTION_ERROR',
      message: error.message ?? 'Live connection request failed.'
    })
  );
}

export async function registerLiveRoutes(
  app,
  { configurationRepository, liveStateService, sessionService, liveHub }
) {
  app.get('/api/v1/live/plants/:plantName', async (request) => {
    const session = await requireSession(request, sessionService);
    const { plantName } = request.params;
    sessionService.assertPlantAccess(session, plantName);

    await configurationRepository.ensureFresh();
    const devices = configurationRepository.getPlantDevices(plantName);
    if (!devices.length) {
      throw new AppError('Configured plant was not found.', {
        statusCode: 404,
        code: 'PLANT_NOT_FOUND'
      });
    }

    return Promise.all(devices.map((device) => liveStateService.getDeviceSnapshot(device)));
  });

  app.get('/api/v1/live/plants/:plantName/devices/:deviceName', async (request) => {
    const session = await requireSession(request, sessionService);
    const { plantName, deviceName } = request.params;
    sessionService.assertPlantAccess(session, plantName);

    await configurationRepository.ensureFresh();
    const device = configurationRepository.getDevice(plantName, deviceName);
    if (!device) {
      throw new AppError('Configured device was not found.', {
        statusCode: 404,
        code: 'DEVICE_NOT_FOUND'
      });
    }

    return liveStateService.getDeviceSnapshot(device);
  });

  app.get('/ws/live', { websocket: true }, (socket, request) => {
    const cleanups = new Set();

    const closeSubscriptions = async () => {
      await Promise.allSettled([...cleanups].map((cleanup) => cleanup()));
      cleanups.clear();
    };

    socket.on('close', () => {
      closeSubscriptions().catch((error) =>
        app.log.warn({ err: error }, 'Live socket cleanup failed')
      );
    });

    socket.on('message', async (rawMessage) => {
      try {
        const requestMessage = JSON.parse(rawMessage.toString());
        if (requestMessage.action !== 'subscribe' || typeof requestMessage.plantName !== 'string') {
          throw new AppError('Live subscription request is invalid.', {
            statusCode: 400,
            code: 'INVALID_LIVE_SUBSCRIPTION'
          });
        }

        const session = await requireSession(request, sessionService);
        sessionService.assertPlantAccess(session, requestMessage.plantName);
        await configurationRepository.ensureFresh();

        const targetDevices = requestMessage.deviceName
          ? [configurationRepository.getDevice(requestMessage.plantName, requestMessage.deviceName)]
          : configurationRepository.getPlantDevices(requestMessage.plantName);

        if (targetDevices.some((device) => !device)) {
          throw new AppError('Configured device was not found.', {
            statusCode: 404,
            code: 'DEVICE_NOT_FOUND'
          });
        }

        await closeSubscriptions();
        for (const device of targetDevices) cleanups.add(await liveHub.subscribe(socket, device));

        const snapshots = await Promise.all(
          targetDevices.map((device) => liveStateService.getDeviceSnapshot(device))
        );
        socket.send(JSON.stringify({ type: 'snapshot', devices: snapshots }));
      } catch (error) {
        sendSocketError(socket, error);
      }
    });
  });
}
