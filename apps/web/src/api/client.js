const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api/v1';
const TELEMETRY_API_BASE_URL = import.meta.env.VITE_TELEMETRY_API_BASE_URL ?? '/telemetry-api/v1';

export class ApiError extends Error {
  constructor(message, { status, code, details } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request(baseUrl, path, options = {}) {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers,
    credentials: 'include'
  });

  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok) {
    const body = contentType.includes('application/json') ? await response.json() : {};
    throw new ApiError(body.message ?? 'The request failed.', {
      status: response.status,
      code: body.error,
      details: body.details
    });
  }
  return contentType.includes('application/json') ? response.json() : response;
}

export const api = {
  get: (path) => request(API_BASE_URL, path),
  post: (path, body) => request(API_BASE_URL, path, { method: 'POST', body: JSON.stringify(body) }),
  put: (path, body) => request(API_BASE_URL, path, { method: 'PUT', body: JSON.stringify(body) }),
  telemetryGet: (path) => request(TELEMETRY_API_BASE_URL, path),
  async download(path, body, fileName) {
    const response = await request(API_BASE_URL, path, {
      method: 'POST',
      body: JSON.stringify(body)
    });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  }
};

export function liveWebSocketUrl() {
  const configured = import.meta.env.VITE_LIVE_WS_URL ?? '/ws/live';
  if (configured.startsWith('ws://') || configured.startsWith('wss://')) return configured;
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${configured}`;
}
