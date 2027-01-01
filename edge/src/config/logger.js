import pino from 'pino';
import './environment.js';

const logger = pino({
    level: process.env.LOG_LEVEL || 'info',
    base: { service: 'historian-edge-collector' },
    redact: ['req.headers.authorization', 'res.headers.authorization']
});

export default logger;
