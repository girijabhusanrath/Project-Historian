import crypto from 'node:crypto';
import logger from '../config/logger.js';

function unauthorized(res) {
    return res.status(401).json({
        success: false,
        message: 'Unauthorized'
    });
}

function timingSafeCompare(a, b) {
    const bufferA = Buffer.from(a, 'utf8');
    const bufferB = Buffer.from(b, 'utf8');

    if (bufferA.length !== bufferB.length) {
        return false;
    }

    return crypto.timingSafeEqual(bufferA, bufferB);
}

export function validateAuthenticationConfiguration() {
    const username = process.env.COLLECTOR_USERNAME;
    const password = process.env.COLLECTOR_PASSWORD;

    if (!username || !password) {
        throw new Error(
            'COLLECTOR_USERNAME and COLLECTOR_PASSWORD must both be configured.'
        );
    }
}

export default function basicAuthMiddleware(req, res, next) {
    try {
        validateAuthenticationConfiguration();

        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith('Basic ')) {
            res.setHeader('WWW-Authenticate', 'Basic realm="Edge Collector"');
            return unauthorized(res);
        }

        const base64Credentials = authHeader.substring(6);
        const credentials = Buffer.from(base64Credentials, 'base64').toString('utf8');
        const separatorIndex = credentials.indexOf(':');

        if (separatorIndex === -1) {
            return unauthorized(res);
        }

        const username = credentials.substring(0, separatorIndex);
        const password = credentials.substring(separatorIndex + 1);

        const validUsername = process.env.COLLECTOR_USERNAME;
        const validPassword = process.env.COLLECTOR_PASSWORD;

        const usernameValid = timingSafeCompare(username, validUsername);
        const passwordValid = timingSafeCompare(password, validPassword);

        if (!usernameValid || !passwordValid) {
            return unauthorized(res);
        }
        req.auth = {username};
        next();

    } catch (error) {
        logger.error({ err: error }, 'Authentication middleware failed');
        return res.status(500).json({
            success: false,
            message: 'Authentication failed.'
        });
    }
}
