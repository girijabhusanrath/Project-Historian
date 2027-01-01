import '../config/environment.js';
import influxClient from '../database/influx/client.js';
import { createBufferTable } from '../database/influx/buffer.table.js';

class BufferInitService {

    constructor() {

        this.tables = [
            'buffer_a',
            'buffer_b'
        ];

    }

    async initialize() {

        const existingTables = await this.getExistingTables();

        for (const table of this.tables) {

            if (existingTables.has(table)) {
                continue;
            }

            await this.createTable(table);

        }

    }

    async getExistingTables() {

        const tables = new Set();

        const query = influxClient.query(
            'SHOW TABLES',
            process.env.INFLUXDB_DATABASE,
            { type: 'sql' }
        );

        for await (const row of query) {

            if (!row.table_name) {
                continue;
            }

            /*
             * Ignore deleted tables.
             *
             * Example:
             *
             * buffer_a_deleted_20260731_103011
             *
             */

            if (
                row.table_name.includes('_deleted_')
            ) {
                continue;
            }

            tables.add(row.table_name);

        }

        return tables;

    }

    async createTable(table) {
        await createBufferTable(table);

    }

}

export default new BufferInitService();
