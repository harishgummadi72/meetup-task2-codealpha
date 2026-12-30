export const SESSION_COOKIE_NAME = 'meetup_session';
export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const ACCOUNT_LOCKOUT_MS = 15 * 60 * 1000;
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000;

export function parseCookieHeader(header: string | undefined | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  const pairs = header.split(';');
  for (const part of pairs) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

export function extractIpPrefix(rawIp: string | undefined | null): string | null {
  if (!rawIp) return null;
  const clean = rawIp.split(',')[0].trim().replace(/^::ffff:/, '');
  if (!clean) return null;
  if (clean.includes('.')) {
    const octets = clean.split('.');
    if (octets.length === 4) return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
  }
  if (clean.includes(':')) {
    const groups = clean.split(':').filter(Boolean);
    return `${groups.slice(0, 3).join(':')}::/48`;
  }
  return null;
}

export function buildAllowedFrameAncestors(extraCsv?: string): string[] {
  const defaults = [
    "'self'",
    'https://aistudio.google.com',
    'https://*.aistudio.google.com',
    'https://*.google.com',
    'https://*.run.app',
  ];
  const extras = (extraCsv || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && /^https:\/\/[a-zA-Z0-9.*:-]+$/.test(s));
  return Array.from(new Set([...defaults, ...extras]));
}

export function isAllowedOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  appUrl?: string,
): boolean {
  if (!originHeader) return false;
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;

  if (appUrl) {
    try {
      const appParsed = new URL(appUrl);
      if (parsed.origin === appParsed.origin) return true;
    } catch {
      // ignore malformed APP_URL
    }
  }

  if (hostHeader) {
    const allowedHost = hostHeader.split(',')[0].trim().toLowerCase();
    if (parsed.host.toLowerCase() === allowedHost) return true;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
  if (hostname.endsWith('.run.app') && parsed.protocol === 'https:') return true;

  return false;
}

export function evaluateAccountLockout(
  currentFailedAttempts: number,
  nowMs = Date.now(),
): { failedAttempts: number; lockedUntil: Date | null; justLocked: boolean } {
  const next = currentFailedAttempts + 1;
  if (next >= MAX_FAILED_LOGIN_ATTEMPTS) {
    return {
      failedAttempts: next,
      lockedUntil: new Date(nowMs + ACCOUNT_LOCKOUT_MS),
      justLocked: true,
    };
  }
  return {
    failedAttempts: next,
    lockedUntil: null,
    justLocked: false,
  };
}

export function validateFileContentSignature(
  headerBytes: Uint8Array,
  filename: string,
  declaredMime: string,
): { ok: boolean; error?: string } {
  const lower = filename.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';
  const mime = (declaredMime || '').split(';')[0].trim().toLowerCase();

  // Always block executable magic numbers regardless of extension
  if (headerBytes.length >= 4) {
    // ELF (\x7fELF)
    if (
      headerBytes[0] === 0x7f &&
      headerBytes[1] === 0x45 &&
      headerBytes[2] === 0x4c &&
      headerBytes[3] === 0x46
    ) {
      return { ok: false, error: 'Executable binary content is not allowed.' };
    }
    // Mach-O (32/64/fat)
    const u32 =
      ((headerBytes[0] << 24) | (headerBytes[1] << 16) | (headerBytes[2] << 8) | headerBytes[3]) >>> 0;
    if (
      u32 === 0xfeedface ||
      u32 === 0xfeedfacf ||
      u32 === 0xcefaedfe ||
      u32 === 0xcffaedfe ||
      u32 === 0xcafebabe
    ) {
      return { ok: false, error: 'Executable binary content is not allowed.' };
    }
  }
  // Windows PE/MZ executable
  if (headerBytes.length >= 2 && headerBytes[0] === 0x4d && headerBytes[1] === 0x5a) {
    return { ok: false, error: 'Windows executable content is not allowed.' };
  }
  // Unix shell script shebang
  if (headerBytes.length >= 2 && headerBytes[0] === 0x23 && headerBytes[1] === 0x21) {
    return { ok: false, error: 'Script files with shebang headers are not allowed.' };
  }

  // Decode head as UTF-8 for text/active-content sniffing
  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(headerBytes.subarray(0, Math.min(headerBytes.length, 512)))
    .toLowerCase();

  if (ext === '.svg' || mime === 'image/svg+xml') {
    return { ok: false, error: 'SVG uploads are disabled to prevent active script content.' };
  }

  // Disguised HTML/JS payload inside non-HTML extensions
  if (
    headText.includes('<script') ||
    headText.includes('<!doctype html') ||
    headText.includes('<html') ||
    headText.includes('javascript:') ||
    headText.includes('onerror=')
  ) {
    return { ok: false, error: 'Active HTML or script content is not allowed inside uploads.' };
  }

  // Validate declared binary formats against real magic bytes
  if (headerBytes.length >= 4) {
    if (ext === '.pdf') {
      const isPdf =
        headerBytes[0] === 0x25 &&
        headerBytes[1] === 0x50 &&
        headerBytes[2] === 0x44 &&
        headerBytes[3] === 0x46;
      if (!isPdf) return { ok: false, error: 'File content does not match PDF format.' };
    }
    if (ext === '.png') {
      const isPng =
        headerBytes.length >= 8 &&
        headerBytes[0] === 0x89 &&
        headerBytes[1] === 0x50 &&
        headerBytes[2] === 0x4e &&
        headerBytes[3] === 0x47;
      if (!isPng) return { ok: false, error: 'File content does not match PNG format.' };
    }
    if (ext === '.jpg' || ext === '.jpeg') {
      const isJpeg = headerBytes[0] === 0xff && headerBytes[1] === 0xd8 && headerBytes[2] === 0xff;
      if (!isJpeg) return { ok: false, error: 'File content does not match JPEG format.' };
    }
    if (ext === '.gif') {
      const isGif = headerBytes[0] === 0x47 && headerBytes[1] === 0x49 && headerBytes[2] === 0x46;
      if (!isGif) return { ok: false, error: 'File content does not match GIF format.' };
    }
    if (ext === '.webp') {
      const isWebp =
        headerBytes.length >= 12 &&
        headerBytes[0] === 0x52 &&
        headerBytes[1] === 0x49 &&
        headerBytes[2] === 0x46 &&
        headerBytes[3] === 0x46 &&
        headerBytes[8] === 0x57 &&
        headerBytes[9] === 0x45 &&
        headerBytes[10] === 0x42 &&
        headerBytes[11] === 0x50;
      if (!isWebp) return { ok: false, error: 'File content does not match WebP format.' };
    }
    if (ext === '.docx' || ext === '.xlsx' || ext === '.pptx' || ext === '.zip') {
      const isZip = headerBytes[0] === 0x50 && headerBytes[1] === 0x4b;
      if (!isZip) return { ok: false, error: 'Office/archive content does not match ZIP signature.' };
    }
  }

  return { ok: true };
}

export function buildStrongPasswordCheck(password: string): { valid: boolean; error?: string } {
  if (password.length < 8) {
    return { valid: false, error: 'Password must be at least 8 characters long.' };
  }
  if (password.length > 128) {
    return { valid: false, error: 'Password must be 128 characters or fewer.' };
  }
  const common = new Set([
    'password',
    'password1',
    'password123',
    '12345678',
    '123456789',
    'qwerty123',
    'letmein1',
    'admin123',
  ]);
  if (common.has(password.toLowerCase())) {
    return { valid: false, error: 'Please choose a less common password.' };
  }
  return { valid: true };
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    const ba = Uint8Array.from(a.match(/.{1,2}/g) || [], (h) => parseInt(h, 16));
    const bb = Uint8Array.from(b.match(/.{1,2}/g) || [], (h) => parseInt(h, 16));
    if (ba.length !== bb.length) return false;
    let diff = 0;
    for (let i = 0; i < ba.length; i++) {
      diff |= ba[i] ^ bb[i];
    }
    return diff === 0;
  } catch {
    return false;
  }
}
