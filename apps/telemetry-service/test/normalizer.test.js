import test from 'node:test';
import assert from 'node:assert/strict';
import { PAYLOAD_TYPES } from '@historian/shared';
import {
  assertPayloadMatchesPlantRoute,
  expandTelemetryEvent,
  makeTelemetryEnvelope,
  splitPayloadIntoEvents,
  validateIncomingPayload
} from '../src/services/normalizer.js';

test('splits a device payload and expands mapped scalar readings', () => {
  const payload = validateIncomingPayload({
    opc_data: {
      'BF-2': {
        'sh-fdr-2': { timestamp: 1786422215, tags: { 'ns=2;s=AMP': 92, 'ns=2;s=RUN': true } }
      }
    }
  });
  const [event] = splitPayloadIntoEvents(payload, 'request-1');
  const node = {
    plantId: 1,
    plantName: 'BF-2',
    deviceId: 2,
    deviceName: 'sh-fdr-2',
    deviceNodeId: 3,
    paramName: 'R Amp',
    unit: 'A',
    colour: '#000000',
    alert: { enabled: false }
  };
  const repository = { getNode: () => node };
  const readings = expandTelemetryEvent(event, repository);
  assert.equal(event.payloadType, PAYLOAD_TYPES.LIVE);
  assert.equal(readings.length, 2);
  assert.equal(readings[0].vNum, 92);
  assert.equal(readings[1].vBool, true);
  assert.equal(readings[0].observedAt.toISOString(), '2026-08-11T04:23:35.000Z');
});

test('accepts BF-1 payload data through the bf1 plant route and builds one envelope', () => {
  const payload = validateIncomingPayload({
    opc_data: {
      'BF-1': {
        incomer: { timestamp: 1786422215, tags: { 'ns=2;s=VOLT': 3820 } }
      }
    }
  });
  const plantName = assertPayloadMatchesPlantRoute(payload, 'bf1');
  const envelope = makeTelemetryEnvelope({ payload, requestId: 'request-1', plantName });
  assert.equal(plantName, 'BF-1');
  assert.equal(envelope.plantName, 'BF-1');
  assert.deepEqual(envelope.payload, payload);
});

test('rejects a payload that does not match its plant ingestion route', () => {
  const payload = validateIncomingPayload({
    opc_data: {
      'BF-2': {
        incomer: { timestamp: 1786422215, tags: { 'ns=2;s=VOLT': 3820 } }
      }
    }
  });
  assert.throws(() => assertPayloadMatchesPlantRoute(payload, 'bf1'), {
    code: 'PLANT_ROUTE_MISMATCH'
  });
});
