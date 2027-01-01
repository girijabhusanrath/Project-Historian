class CollectorService {

    async processPayload({ measurement = 'opc_data', metrics = []}) {

        const normalizedMetrics = this.extractMetrics(metrics);

        const snapshot = {[measurement]: {}};

        for (const metric of normalizedMetrics) {

            const tags = metric.tags ?? {};
            const fields = metric.fields ?? {};
            const plantCode = tags.plant_code;
            const deviceName = tags.device_name;
            const nodeId = tags.id;
            const value = fields.value;
            const timestamp = Number(metric.timestamp);

            if ( !plantCode || !deviceName || !nodeId || value === undefined || Number.isNaN(timestamp))
            {continue;}

            if (!snapshot[measurement][plantCode]) { snapshot[measurement][plantCode] = {};}

            if (!snapshot[measurement][plantCode][deviceName]) {
                snapshot[measurement][plantCode][deviceName] = {
                    timestamp,
                    tags: {} 
                };}

            const device = snapshot[measurement][plantCode][deviceName];
            if (timestamp > device.timestamp) { device.timestamp = timestamp;}

            const existingNode = device.tags[nodeId];

            if (!existingNode) { device.tags[nodeId] = {
                    value,
                    timestamp
                };
                continue;
            }

            if (timestamp > existingNode.timestamp) {
                device.tags[nodeId] = {
                    value,
                    timestamp
                };
            }
        }

        for (const plant of Object.values(snapshot[measurement])) {
            for (const device of Object.values(plant)) {
                for (const [nodeId, node] of Object.entries(device.tags)) {
                    device.tags[nodeId] = node.value;
                }
            }
        }
        return snapshot;
    }

    extractMetrics(payload) {
        if (Array.isArray(payload) && payload.length > 0) {
            return payload;
        }

        if (Array.isArray(payload?.metrics) && payload.metrics.length > 0) {
            return payload.metrics;
        }

        if (payload?.tags && payload?.fields) {
            return [payload];
        }

        const error = new Error(
            'Invalid payload. Expected non-empty metrics or a Telegraf { metrics: [] } batch.'
        );
        error.status = 400;
        throw error;
    }
}

export default new CollectorService();
