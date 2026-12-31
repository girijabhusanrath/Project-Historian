import test from 'node:test';
import assert from 'node:assert/strict';
import { PAYLOAD_TYPES } from '@historian/shared';
import { buildAlertChanges, evaluateAlert } from '../src/services/alert-service.js';

function reading(value, payloadType = PAYLOAD_TYPES.LIVE) {
  return {
    value,
    payloadType,
    observedAt: new Date('2026-08-18T10:00:00.000Z'),
    deviceNodeId: 11,
    alert: {
      enabled: true,
      highMax: 100,
      highMin: 90,
      lowMax: 20,
      lowMin: 30,
      aboveHighMaxComment: 'Critical high',
      betweenHighComment: 'High',
      betweenLowComment: 'Low',
      lowMinComment: 'Critical low'
    }
  };
}

test('evaluates configured alert thresholds in the approved order', () => {
  assert.equal(evaluateAlert(reading(100)).level, 'HIGH_MAX');
  assert.equal(evaluateAlert(reading(95)).level, 'HIGH');
  assert.equal(evaluateAlert(reading(20)).level, 'LOW_MIN');
  assert.equal(evaluateAlert(reading(25)).level, 'LOW');
  assert.equal(evaluateAlert(reading(50)), null);
});

test('creates active live alerts and resolves a normal live reading', () => {
  const changes = buildAlertChanges([reading(100), reading(50)]);
  assert.equal(changes.alerts.length, 1);
  assert.equal(changes.alerts[0].status, 'ACTIVE');
  assert.equal(changes.normalLiveReadings.length, 1);
});

test('historical violations are records but do not become current active alerts', () => {
  const changes = buildAlertChanges([reading(100, PAYLOAD_TYPES.HISTORICAL)]);
  assert.equal(changes.alerts[0].status, 'RESOLVED');
  assert.equal(changes.normalLiveReadings.length, 0);
});
