import express from 'express';
import cors from 'cors';
import pinoHttp from 'pino-http';

import collectorRouter from './routes/collector.route.js';
import logger from './config/logger.js';

const app = express();

//--------------------------------------------------
// Middlewares
//--------------------------------------------------

app.use(cors());

app.use(pinoHttp({
    logger,
    redact: ['req.headers.authorization']
}));

app.use(express.json({
    limit: '10mb'
}));

app.use(express.urlencoded({
    extended: true
}));

//--------------------------------------------------
// Health Check
//--------------------------------------------------

app.get('/health', (req, res) => {

    res.status(200).json({
        success: true,
        service: 'Historian Edge Collector',
        status: 'UP',
        timestamp: Date.now()
    });

});

//--------------------------------------------------
// Routes
//--------------------------------------------------

app.use('/api/v1', collectorRouter);

//--------------------------------------------------
// 404
//--------------------------------------------------

app.use((req, res) => {

    res.status(404).json({
        success: false,
        message: 'Route not found.'
    });

});

//--------------------------------------------------
// Global Error Handler
//--------------------------------------------------

app.use((err, req, res, next) => {

    req.log.error({ err }, 'Request failed');

    res.status(err.status || 500).json({

        success: false,

        message:
            process.env.NODE_ENV === 'production'
                ? 'Internal Server Error.'
                : err.message

    });

});

export default app;
