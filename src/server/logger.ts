const REDACT_KEYS = /password|token|secret|authorization|cookie|csrftoken|transcript|audio|base64|content|body/i;

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[depth_limit]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.length > 240 ? `${value.slice(0, 240)}…` : value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeValue(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (REDACT_KEYS.test(k)) {
      out[k] = '[redacted]';
    } else {
      out[k] = sanitizeValue(v, depth + 1);
    }
  }
  return out;
}

export function logEvent(
  level: 'info' | 'warn' | 'error',
  event: string,
  fields: Record<string, unknown> = {},
): void {
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    ...(sanitizeValue(fields) as Record<string, unknown>),
  };
  const line = JSON.stringify(payload);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}
