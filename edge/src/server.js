import http from 'http';

import app from './app.js';
import logger from './config/logger.js';
import { validateRuntimeConfiguration } from './config/environment.js';
import bufferInitService from './services/buffer.init.js';

const PORT = Number(process.env.PORT) || 3000;

async function bootstrap() {
    try {
        validateRuntimeConfiguration();
        logger.info({ port: PORT }, 'Starting Historian Edge Collector');

        await bufferInitService.initialize();
        logger.info('Buffer tables initialized');

        const server = http.createServer(app);

        server.listen(PORT, () => {
            logger.info({ port: PORT }, 'Historian Edge Collector started');
        });
    } catch (error) {
        logger.fatal({ err: error }, 'Application startup failed');
        process.exit(1);
    }
}

bootstrap();