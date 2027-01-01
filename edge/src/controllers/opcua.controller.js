import collectorService from '../services/collector.services.js';
import senderService from '../services/sender.service.js';
import bufferService from '../services/buffer.service.js';
import replayService from '../services/replay.service.js';
import bufferState from '../state/buffer.state.js';
import logger from '../config/logger.js';

export async function receiveData(req, res, next) {

    try {
        const snapshot = await collectorService.processPayload({
            measurement: 'opc_data',
            metrics: req.body
        });
        try {

            await senderService.send(snapshot);

            if (!bufferState.isReplayInProgress()) {

                replayService
                    .replay()
                    .catch((error) => {
                        logger.error({ err: error }, 'Replay service failed');
                    });

            }

            return res.status(200).json({
                success: true,
                buffered: false,
                message: 'Snapshot forwarded successfully.'
            });

        } catch (error) {
            logger.warn({
                code: error.code,
                upstreamStatus: error.response?.status
            }, 'Historian post failed; buffering snapshot locally');

            const result = await bufferService.save({
                snapshot,
                protocol: 'opcua'
            });

            return res.status(202).json({
                success: true,
                buffered: true,
                snapshotId: result.snapshotId,
                table: result.table,
                bufferedPoints: result.bufferedPoints,
                message: 'Historian unavailable. Snapshot buffered.'
            });

        }

    } catch (error) {

        next(error);

    }

}
