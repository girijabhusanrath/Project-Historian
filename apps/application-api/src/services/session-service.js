import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { ForbiddenError, UnauthorizedError } from '@historian/shared';

const SESSION_PREFIX = 'historian:session:';

function parseAccessTabs(accessTabs) {
  return [
    ...new Set(
      String(accessTabs ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    )
  ];
}

export class SessionService {
  constructor({ redis, config }) {
    this.redis = redis;
    this.config = config;
  }

  async create(user) {
    const now = Date.now();
    const sessionId = randomUUID();
    const absoluteExpiresAt = now + this.config.SESSION_ABSOLUTE_HOURS * 60 * 60 * 1000;
    const session = {
      userName: user.user_name,
      role: user.role,
      gender: user.gender,
      position: user.position,
      dob: user.dob ? new Date(user.dob).toISOString().slice(0, 10) : null,
      accessTabs: parseAccessTabs(user.access_tabs),
      downloadAllowed: Boolean(user.download_allowed),
      loginTime: new Date(now).toISOString(),
      lastActivity: new Date(now).toISOString(),
      absoluteExpiresAt,
      status: 'ACTIVE'
    };
    await this.save(sessionId, session);
    return { sessionId, session, token: await this.sign(sessionId, session.userName) };
  }

  async sign(sessionId, userName) {
    return new SignJWT({ sid: sessionId })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(userName)
      .setIssuer(this.config.JWT_ISSUER)
      .setAudience(this.config.JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${this.config.JWT_TTL_MINUTES}m`)
      .sign(this.config.jwtSecret);
  }

  async authenticate(token, { touch = true } = {}) {
    if (!token) throw new UnauthorizedError();
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.config.jwtSecret, {
        issuer: this.config.JWT_ISSUER,
        audience: this.config.JWT_AUDIENCE
      }));
    } catch {
      throw new UnauthorizedError('Invalid or expired authentication token.');
    }
    if (typeof payload.sid !== 'string' || typeof payload.sub !== 'string') {
      throw new UnauthorizedError('Authentication token is missing session identity.');
    }

    const serialized = await this.redis.get(`${SESSION_PREFIX}${payload.sid}`);
    if (!serialized) throw new UnauthorizedError('Your session is no longer active.');
    const session = JSON.parse(serialized);
    if (session.status !== 'ACTIVE' || session.userName !== payload.sub) {
      throw new UnauthorizedError('Your session is no longer active.');
    }
    if (Date.now() >= session.absoluteExpiresAt) {
      await this.redis.del(`${SESSION_PREFIX}${payload.sid}`);
      throw new UnauthorizedError('Your session has expired.');
    }

    if (touch) {
      session.lastActivity = new Date().toISOString();
      await this.save(payload.sid, session);
    }
    return { sessionId: payload.sid, ...session };
  }

  async save(sessionId, session) {
    const remainingAbsoluteMs = session.absoluteExpiresAt - Date.now();
    const idleMs = this.config.SESSION_IDLE_MINUTES * 60 * 1000;
    const ttlMs = Math.min(remainingAbsoluteMs, idleMs);
    if (ttlMs <= 0) return this.redis.del(`${SESSION_PREFIX}${sessionId}`);
    return this.redis.set(`${SESSION_PREFIX}${sessionId}`, JSON.stringify(session), { PX: ttlMs });
  }

  async revoke(sessionId) {
    await this.redis.del(`${SESSION_PREFIX}${sessionId}`);
  }

  assertPlantAccess(session, plantName) {
    if (!session.accessTabs.includes(plantName)) throw new ForbiddenError();
  }

  assertDownloadAccess(session) {
    if (!session.downloadAllowed) {
      throw new ForbiddenError(
        'You are not allowed to download this data. Please contact the digital team.'
      );
    }
  }
}
