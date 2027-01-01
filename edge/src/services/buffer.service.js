import crypto from 'node:crypto';
import { Point } from '@influxdata/influxdb3-client';
import influxClient from '../database/influx/client.js';
import bufferState from '../state/buffer.state.js';

function toInfluxTimestamp(timestamp) {
    // Telegraf JSON commonly emits Unix seconds; JavaScript Date expects milliseconds.
    const milliseconds = timestamp < 100_000_000_000
        ? timestamp * 1000
        : timestamp;

    return new Date(milliseconds);
}

class BufferService {

    async save({ snapshot, protocol = 'opcua' }) {
        if (!snapshot || typeof snapshot !== 'object') {
            throw new Error('Invalid snapshot.');
        }

        const measurementName = Object.keys(snapshot)[0];

        if (!measurementName) {
            throw new Error('Snapshot is empty.');
        }

        const measurementData = snapshot[measurementName];
        if (!measurementData || typeof measurementData !== 'object') {
            throw new Error('Invalid measurement data.');
        }

        const snapshotId = crypto.randomUUID();
        const table = bufferState.getActiveTable();
        const points = [];
        let sequenceNo = 1;

        for (const [plantCode, devices] of Object.entries(measurementData)) {
            if (!devices || typeof devices !== 'object') continue;

            for (const [deviceName, device] of Object.entries(devices)) {
                if (!device || typeof device !== 'object') continue;

                const deviceTimestamp = Number.isFinite(Number(device.timestamp))
                    ? Number(device.timestamp)
                    : Date.now();

                if (!device.tags || typeof device.tags !== 'object') {
                    continue;
                }

                for (const [tagName, tagValue] of Object.entries(device.tags)) {

                    if (tagValue === null || tagValue === undefined) {
                        continue;
                    }

                    const point = Point.measurement(table)
                        .setTag('protocol', protocol)
                        .setTag('plant_code', plantCode)
                        .setTag('device_name', deviceName)
                        .setTag('tag_name', tagName)
                        .setTag('snapshot_id', snapshotId)
                        .setIntegerField('device_timestamp', deviceTimestamp)
                        .setIntegerField('sequence_no', sequenceNo++)
                        .setTimestamp(toInfluxTimestamp(deviceTimestamp));

                    switch (typeof tagValue) {
                        case 'number':
                            if (!Number.isFinite(tagValue)) {
                                continue;
                            }
                            if (Number.isInteger(tagValue)) {
                                point.setIntegerField('v_int', tagValue);
                            } else {
                                point.setFloatField('v_float', tagValue);
                            }
                            break;

                        case 'boolean':
                            point.setBooleanField('v_bool', tagValue);
                            break;

                        default:
                            point.setStringField('v_str', String(tagValue));
                    }

                    points.push(point);
                }
            }
        }

        if (points.length === 0) {
            throw new Error('No tag values found to buffer.');
        }

        await influxClient.write(points);

        return {
            snapshotId,
            table,
            bufferedPoints: points.length
        };
    }
}

export default new BufferService();
