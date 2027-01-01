import { getReplayWindowMs } from '../config/environment.js';
import influxClient from '../database/influx/client.js';
import { recreateBufferTable } from '../database/influx/buffer.table.js';
import bufferState from '../state/buffer.state.js';
import senderService from './sender.service.js';


class ReplayService {
    constructor() {
        this.windowMs = getReplayWindowMs();
    }

    async replay() {
    if (bufferState.isReplayInProgress()) {
        return;
    }

    const replayCandidate = bufferState.getReplayCandidate();
    const hasBufferedData = await this.hasBufferedData(replayCandidate);

    if (!hasBufferedData) {
        return;
    }

    if (!bufferState.startReplay()) {
        return;
    }

    let replayTable;
    try {
        replayTable = bufferState.prepareReplay();
        let currentTimestamp = await this.getNextTimestamp(replayTable);
        while (currentTimestamp !== null) {
            const endTimestamp = currentTimestamp + this.windowMs;

            const rows = await this.fetchRows(
                    replayTable,
                    currentTimestamp,
                    endTimestamp
                );

            if (rows.length > 0) {
                const snapshots = this.buildSnapshots(rows);
                await this.sendSnapshots(snapshots);
            }
            currentTimestamp =await this.getNextTimestamp(replayTable,endTimestamp);
        }
        await this.recreateTable(replayTable);
        bufferState.completeReplay(replayTable);
    }
    finally {
        bufferState.finishReplay();
    }
}

    async hasBufferedData(table) {
        const query = influxClient.query(
            `SELECT snapshot_id FROM ${table} LIMIT 1`,
            process.env.INFLUXDB_DATABASE,
            { type: 'sql' }
        );

        for await (const _ of query) {
            return true;
        }

        return false;
    }

    async getNextTimestamp(table, afterTimestamp = null) {
    let sql;
    if (afterTimestamp === null) {
        sql = `SELECT MIN(device_timestamp) AS device_timestamp FROM ${table}`;
    } else {
        sql = `SELECT MIN(device_timestamp) AS device_timestamp FROM ${table} WHERE device_timestamp >= ${afterTimestamp}`;
    }

    const query = influxClient.query(sql, process.env.INFLUXDB_DATABASE,
        { type: 'sql' }
    );

    for await (const row of query) {

        if (
            row.device_timestamp === null ||
            row.device_timestamp === undefined
        ) {
            return null;
        }

        return Number(row.device_timestamp);

    }

    return null;

}

    async fetchRows(
    table,
    startTimestamp,
    endTimestamp
) {

    const sql = `
        SELECT
            protocol,
            plant_code,
            device_name,
            tag_name,
            snapshot_id,
            device_timestamp,
            sequence_no,
            v_int,
            v_float,
            v_bool,
            v_str
        FROM
            ${table}
        WHERE
            device_timestamp >= ${startTimestamp}
        AND
            device_timestamp < ${endTimestamp}
        ORDER BY
            device_timestamp,
            snapshot_id,
            sequence_no
    `;

    const query = influxClient.query(
        sql,
        process.env.INFLUXDB_DATABASE,
        { type: 'sql' }
    );

    const rows = [];

    for await (const row of query) {

        rows.push({
            protocol: row.protocol,
            plant_code: row.plant_code,
            device_name: row.device_name,
            tag_name: row.tag_name,
            snapshot_id: row.snapshot_id,
            device_timestamp: Number(row.device_timestamp),
            sequence_no: Number(row.sequence_no),
            v_int: row.v_int,
            v_float: row.v_float,
            v_bool: row.v_bool,
            v_str: row.v_str
        });

    }

    return rows;

}

    buildSnapshots(rows) {

    if (!Array.isArray(rows) || rows.length === 0) {
        return [];
    }

    const snapshots = new Map();

    for (const row of rows) {

        const snapshotId = row.snapshot_id;

        if (!snapshots.has(snapshotId)) {

            snapshots.set(snapshotId, {
                protocol: row.protocol,
                measurement: 'hist_opc_data',
                data: {}
            });

        }

        const snapshot = snapshots.get(snapshotId);

        if (!snapshot.data[row.plant_code]) {
            snapshot.data[row.plant_code] = {};
        }

        if (!snapshot.data[row.plant_code][row.device_name]) {
            snapshot.data[row.plant_code][row.device_name] = {
                timestamp: row.device_timestamp,
                tags: {}
            };
        }


        snapshot.data[row.plant_code][row.device_name]
            .tags[row.tag_name] =
            this.resolveTagValue(row);

    }


    const replaySnapshots = [];

    for (const snapshot of snapshots.values()) {

        replaySnapshots.push({

            [snapshot.measurement]: snapshot.data

        });

    }

    return replaySnapshots;

}

resolveTagValue(row) {

    if (row.v_int !== null && row.v_int !== undefined) {
        const value = Number(row.v_int);
        if (Number.isFinite(value)) {
            return value;
        }
    }

    if (row.v_float !== null && row.v_float !== undefined) {
        const value = Number(row.v_float);
        if (Number.isFinite(value)) {
            return value;
        }
    }

    if (row.v_bool !== null && row.v_bool !== undefined) {
        return row.v_bool;
    }

    if (row.v_str !== null && row.v_str !== undefined) {
        return String(row.v_str);
    }

    return null;

}

   async sendSnapshots(snapshots) {

    if (!Array.isArray(snapshots) || snapshots.length === 0) {
        return;
    }

    for (const snapshot of snapshots) {

        const response = await senderService.send(snapshot);

        if (response.status < 200 || response.status >= 300) {
            throw new Error(
                `Replay failed. Historian returned HTTP ${response.status}.`
            );
        }

    }

}

    async recreateTable(table) {
    await recreateBufferTable(table);

}

}

export default new ReplayService();
