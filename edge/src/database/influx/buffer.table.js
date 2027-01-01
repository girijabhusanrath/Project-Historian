import axios from 'axios';
import '../../config/environment.js';

const tableApi = axios.create({
    baseURL: process.env.INFLUXDB_HOST,
    headers: {
        Authorization: `Bearer ${process.env.INFLUXDB_TOKEN}`,
        'Content-Type': 'application/json'
    }
});

const tags = [
    'protocol',
    'plant_code',
    'device_name',
    'tag_name',
    'snapshot_id'
];

const fields = [
    { name: 'device_timestamp', type: 'int64' },
    { name: 'sequence_no', type: 'int64' },
    { name: 'v_int', type: 'int64' },
    { name: 'v_float', type: 'float64' },
    { name: 'v_bool', type: 'bool' },
    { name: 'v_str', type: 'utf8' }
];

export async function createBufferTable(table) {
    await tableApi.post('/api/v3/configure/table', {
        db: process.env.INFLUXDB_DATABASE,
        table,
        tags,
        fields
    });
}

export async function recreateBufferTable(table) {
    try {
        await tableApi.delete('/api/v3/configure/table', {
            params: {
                db: process.env.INFLUXDB_DATABASE,
                table,
                hard_delete_at: 'now'
            }
        });
    } catch (error) {
        if (error.response?.status !== 404) {
            throw error;
        }
    }

    await createBufferTable(table);
}
