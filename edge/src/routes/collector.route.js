import { Router } from 'express';
import basicAuthMiddleware from '../middleware/basicAuth.middleware.js';
import * as opcuaController from '../controllers/opcua.controller.js';
import * as mqttController from '../controllers/mqtt.controller.js';

const router = Router();

router.post( '/opcua', basicAuthMiddleware, opcuaController.receiveData);
router.post( '/mqtt', basicAuthMiddleware, mqttController.receiveData);

export default router;