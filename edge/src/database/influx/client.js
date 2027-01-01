import '../../config/environment.js';
import { InfluxDBClient } from '@influxdata/influxdb3-client';

const influxClient = new InfluxDBClient({
    host: process.env.INFLUXDB_HOST,
    token: process.env.INFLUXDB_TOKEN,
    database: process.env.INFLUXDB_DATABASE
});

export default influxClient;

/*
Create Client
↓
Export clientInformation
*/
