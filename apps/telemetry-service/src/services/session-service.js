import { jwtVerify } from 'jose';
import { ForbiddenError, UnauthorizedError } from '@historian/shared';

const SESSION_PREFIX = 'historian:session:';

export class SessionService {
  constructor({
    command,
    jwtSecret,
    issuer = 'central-historian',
    audience = 'central-historian-web'
  }) {
    this.command = command;
    this.jwtSecret = jwtSecret;
    this.issuer = issuer;
    this.audience = audience;
  }

  async authenticate(token) {
    if (!token) throw new UnauthorizedError();

    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.jwtSecret, {
        issuer: this.issuer,
        audience: this.audience
      }));
    } catch {
      throw new UnauthorizedError('Invalid or expired authentication token.');
    }

    if (typeof payload.sid !== 'string' || typeof payload.sub !== 'string') {
      throw new UnauthorizedError('Authentication token is missing session identity.');
    }

    const serialized = await this.command.get(`${SESSION_PREFIX}${payload.sid}`);
    if (!serialized) throw new UnauthorizedError('Your session is no longer active.');

    const session = JSON.parse(serialized);
    if (session.status !== 'ACTIVE' || session.userName !== payload.sub) {
      throw new UnauthorizedError('Your session is no longer active.');
    }

    return { ...session, sessionId: payload.sid };
  }

  assertPlantAccess(session, plantName) {
    if (!session.accessTabs?.includes(plantName)) throw new ForbiddenError();
  }
}
