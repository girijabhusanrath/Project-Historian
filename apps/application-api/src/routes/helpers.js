import { z } from 'zod';
import { AppError } from '@historian/shared';

// PostgreSQL receives this as a bound interval parameter, never interpolated SQL.
// Keeping the accepted grammar deliberately small prevents surprising intervals and
// gives the UI one format to use for trends and reports.
export const sampleIntervalSchema = z
  .string()
  .trim()
  .regex(
    /^(raw|whole range|[1-9]\d{0,5} (second|minute|hour|day|month)s?)$/,
    'Sample interval must be raw, whole range, or a positive number followed by second, minute, hour, day, or month.'
  );

export const timeRangeSchema = z
  .object({
    startTime: z.string().datetime({ offset: true }),
    endTime: z.string().datetime({ offset: true })
  })
  .refine((value) => new Date(value.startTime) < new Date(value.endTime), {
    message: 'startTime must be before endTime.'
  });

export function tokenFromRequest(request) {
  const authorization = request.headers.authorization;
  if (typeof authorization === 'string' && authorization.startsWith('Bearer '))
    return authorization.slice(7);
  return request.cookies?.historian_token;
}

export async function requireSession(request, sessionService) {
  const session = await sessionService.authenticate(tokenFromRequest(request));
  request.session = session;
  return session;
}

export function parseRequest(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AppError('Request validation failed.', {
      statusCode: 400,
      code: 'INVALID_REQUEST',
      details: parsed.error.issues
    });
  }
  return parsed.data;
}

export function assertPlantAccess(sessionService, session, plantNames) {
  for (const plantName of plantNames) sessionService.assertPlantAccess(session, plantName);
}
