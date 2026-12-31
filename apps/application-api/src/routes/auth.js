import { z } from 'zod';
import { parseRequest, requireSession } from './helpers.js';

const loginSchema = z.object({
  userName: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(1024),
  role: z.string().trim().min(1).max(100)
});

function cookieOptions(config) {
  return {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: 'lax',
    path: '/',
    maxAge: config.SESSION_ABSOLUTE_HOURS * 60 * 60
  };
}

function publicSession(session) {
  return {
    userName: session.userName,
    role: session.role,
    gender: session.gender,
    position: session.position,
    dob: session.dob,
    downloadAllowed: session.downloadAllowed
  };
}

export async function registerAuthRoutes(app, { authService, sessionService, config }) {
  app.post('/api/v1/auth/login', async (request, reply) => {
    const credentials = parseRequest(loginSchema, request.body);
    const { token, session } = await authService.login(credentials);
    reply.setCookie('historian_token', token, cookieOptions(config));
    return { profile: publicSession(session) };
  });

  app.post('/api/v1/auth/refresh', async (request, reply) => {
    const session = await requireSession(request, sessionService);
    const token = await sessionService.sign(session.sessionId, session.userName);
    reply.setCookie('historian_token', token, cookieOptions(config));
    return { profile: publicSession(session) };
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    const session = await requireSession(request, sessionService);
    await sessionService.revoke(session.sessionId);
    reply.clearCookie('historian_token', { path: '/' });
    return reply.code(204).send();
  });

  app.get('/api/v1/auth/me', async (request) => {
    const session = await requireSession(request, sessionService);
    return { profile: publicSession(session) };
  });
}
