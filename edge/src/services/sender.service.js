import axios from 'axios';
import '../config/environment.js';

class SenderService {
    constructor() {

        this.client = axios.create({
            baseURL: process.env.MAIN_SERVER_API,
            timeout: Number(process.env.API_TIMEOUT_MS) || 10000,
            headers: {'Content-Type': 'application/json'}
        });
    }

    async send(snapshot) {
        if (!snapshot) {throw new Error('Snapshot is required.');}

        const response = await this.client.post(
            '/api/v1/historian/ingest',snapshot
        );
        return response;
    }
}
export default new SenderService();
