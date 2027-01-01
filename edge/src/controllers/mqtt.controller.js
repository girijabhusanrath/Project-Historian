import collectorService from '../services/collector.services.js';

export async function receiveData(req, res, next) {
    try {
        await collectorService.processPayload({
            measurement: 'opc_data',
            metrics: req.body
        });

        return res.status(200).json({
            success: true,
            message: 'Payload accepted.'
        });

    } catch (error) {
        next(error);
    }
}