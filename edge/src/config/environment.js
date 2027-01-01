import dotenv from 'dotenv';

dotenv.config({ quiet: true });

function required(name) {
    const value = process.env[name];
    if (!value) throw new Error(`${name} must be configured.`);
    return value;
}

function positiveInteger(name, fallback) {
    const value = process.env[name] === undefined ? fallback : Number(process.env[name]);
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`${name} must be a positive integer.`);
    }
    return value;
}

export function getReplayWindowMs() {
    return positiveInteger('REPLAY_WINDOW_MS', 30000);
}

export function validateRuntimeConfiguration() {
    required('INFLUXDB_HOST');
    required('INFLUXDB_TOKEN');
    required('INFLUXDB_DATABASE');
    required('COLLECTOR_USERNAME');
    required('COLLECTOR_PASSWORD');

    try {
        new URL(required('MAIN_SERVER_API'));
    } catch {
        throw new Error('MAIN_SERVER_API must be a valid URL.');
    }

    positiveInteger('API_TIMEOUT_MS', 10000);
    getReplayWindowMs();
}
