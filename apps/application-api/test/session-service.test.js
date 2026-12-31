import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionService } from '../src/services/session-service.js';

class MemoryRedis {
  constructor() {
    this.values = new Map();
  }
  async set(key, value) {
    this.values.set(key, value);
  }
  async get(key) {
    return this.values.get(key) ?? null;
  }
  async del(key) {
    this.values.delete(key);
  }
}

const config = {
  SESSION_ABSOLUTE_HOURS: 8,
  SESSION_IDLE_MINUTES: 30,
  JWT_ISSUER: 'central-historian',
  JWT_AUDIENCE: 'central-historian-web',
  JWT_TTL_MINUTES: 15,
  jwtSecret: new TextEncoder().encode('this-is-a-test-secret-that-is-more-than-thirty-two-bytes')
};

test('session captures access permissions in Redis and is JWT-authenticated', async () => {
  const service = new SessionService({ redis: new MemoryRedis(), config });
  const created = await service.create({
    user_name: 'operator',
    role: 'viewer',
    gender: 'Other',
    position: 'Engineer',
    dob: null,
    access_tabs: 'BF-1, BF-2, BF-1',
    download_allowed: 1
  });
  const session = await service.authenticate(created.token);
  assert.deepEqual(session.accessTabs, ['BF-1', 'BF-2']);
  assert.equal(session.downloadAllowed, true);
  assert.doesNotThrow(() => service.assertPlantAccess(session, 'BF-1'));
  assert.throws(() => service.assertPlantAccess(session, 'BF-3'));
});
