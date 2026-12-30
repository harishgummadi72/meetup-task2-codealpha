import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import argon2 from 'argon2';
import { db } from '../db/index.ts';
import { auditLogs } from '../db/schema.ts';
import { validateFileContentSignature } from '../utils/securityPolicy.ts';

let ephemeralDevSecret: string | null = null;
let warnedDevSecret = false;

/**
 * Returns the managed HMAC signing secret from environment configuration.
 * Never persists generated secrets to local disk.
 * In production, fails fast if SESSION_SECRET is unset or shorter than 32 chars.
 */
export function getSessionSecret(): string {
  const envSecret = process.env['SESSION_SECRET']?.trim();
  if (envSecret && envSecret.length >= 32) {
    return envSecret;
  }

  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('SESSION_SECRET environment variable (min 32 chars) must be configured in production.');
  }

  if (!ephemeralDevSecret) {
    ephemeralDevSecret = crypto.randomBytes(32).toString('hex');
    if (!warnedDevSecret) {
      warnedDevSecret = true;
      console.warn(
        '[security] SESSION_SECRET is unset; using an ephemeral in-memory secret for this development process. Configure SESSION_SECRET in Secrets before deploying.',
      );
    }
  }
  return ephemeralDevSecret;
}

const ARGON2_OPTIONS = {
  type: argon2.argon2id as 0 | 1 | 2,
  memoryCost: 19456, // 19 MiB OWASP baseline
  timeCost: 2,
  parallelism: 1,
  raw: false as const,
};

/**
 * Asynchronous Argon2id password hashing (never synchronous).
 */
export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

let dummyArgon2HashPromise: Promise<string> | null = null;

function getDummyArgon2Hash(): Promise<string> {
  if (!dummyArgon2HashPromise) {
    dummyArgon2HashPromise = hashPassword(crypto.randomBytes(24).toString('hex'));
  }
  return dummyArgon2HashPromise;
}

function scryptAsync(password: string, salt: string, keyLen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keyLen, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

/**
 * Asynchronous password verification supporting Argon2id and seamless migration
 * from legacy async scrypt hashes (`salt:hex`). Runs a dummy Argon2id check when
 * storedHash is absent to reduce timing differences.
 */
export async function verifyPassword(
  password: string,
  storedHash: string | null | undefined,
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (!storedHash) {
    try {
      await argon2.verify(await getDummyArgon2Hash(), password);
    } catch {
      // ignore
    }
    return { valid: false, needsRehash: false };
  }

  if (storedHash.startsWith('$argon2id$')) {
    try {
      const valid = await argon2.verify(storedHash, password);
      const needsRehash = valid ? argon2.needsRehash(storedHash, ARGON2_OPTIONS) : false;
      return { valid, needsRehash };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  // Legacy scrypt format fallback (strictly async, transparently upgraded to Argon2id on login)
  if (storedHash.includes(':')) {
    const [salt, expectedHex] = storedHash.split(':');
    if (!salt || !expectedHex) return { valid: false, needsRehash: false };
    try {
      const derived = await scryptAsync(password, salt, 64);
      const expected = Buffer.from(expectedHex, 'hex');
      if (derived.length !== expected.length) return { valid: false, needsRehash: false };
      const valid = crypto.timingSafeEqual(derived, expected);
      return { valid, needsRehash: valid };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  return { valid: false, needsRehash: false };
}

export function createOpaqueToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(32).toString('base64url');
  return { raw, hash: hashToken(raw) };
}

export function hashToken(raw: string): string {
  return crypto.createHmac('sha256', getSessionSecret()).update(raw).digest('hex');
}

export function verifyTokenHashConstantTime(raw: string, expectedHash: string | null | undefined): boolean {
  if (!raw || !expectedHash) return false;
  const actualBuf = Buffer.from(hashToken(raw), 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export const UPLOAD_ROOT = path.resolve(process.cwd(), 'data', 'private_uploads');

export function ensureUploadRoot(): string {
  if (!fs.existsSync(UPLOAD_ROOT)) {
    fs.mkdirSync(UPLOAD_ROOT, { recursive: true });
  }
  return UPLOAD_ROOT;
}

export function resolveSafeUploadPath(storedName: string): string {
  const safeBase = path.basename(storedName);
  if (!safeBase || safeBase === '.' || safeBase === '..' || safeBase.includes('\0')) {
    throw new Error('Invalid file path.');
  }
  const baseDir = ensureUploadRoot();
  const resolved = path.resolve(baseDir, safeBase);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid file path.');
  }
  return resolved;
}

/**
 * Reads the first 512 bytes of a stored upload and validates content signatures
 * against declared extension/MIME and known executable/script markers.
 */
export async function inspectUploadedFileContent(
  storedFilename: string,
  originalFilename: string,
  mimeType: string,
): Promise<{ ok: boolean; error?: string }> {
  const filePath = resolveSafeUploadPath(storedFilename);
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(512);
    const { bytesRead } = await handle.read(buffer, 0, 512, 0);
    return validateFileContentSignature(
      buffer.subarray(0, bytesRead),
      originalFilename,
      mimeType,
    );
  } finally {
    await handle.close();
  }
}

export async function logAudit(params: {
  workspaceId?: string | null;
  actorId?: string | null;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  requestId?: string | null;
  ipPrefix?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  // Strip any accidental secret/transcript fields before persistence
  const sanitizedMeta: Record<string, unknown> = {};
  if (params.metadata) {
    const blockedKeys = ['password', 'passwordhash', 'token', 'secret', 'csrftoken', 'transcript', 'body', 'content'];
    for (const [key, value] of Object.entries(params.metadata)) {
      if (blockedKeys.includes(key.toLowerCase())) continue;
      sanitizedMeta[key] = value;
    }
  }

  try {
    await db.insert(auditLogs).values({
      workspaceId: params.workspaceId ?? null,
      actorId: params.actorId ?? null,
      actorEmail: params.actorEmail.slice(0, 160),
      action: params.action.slice(0, 80),
      resourceType: params.resourceType.slice(0, 60),
      resourceId: params.resourceId ?? null,
      requestId: params.requestId ? params.requestId.slice(0, 80) : null,
      ipPrefix: params.ipPrefix ? params.ipPrefix.slice(0, 60) : null,
      metadata: sanitizedMeta,
    });
  } catch (err) {
    console.error('Audit log insert failed:', err instanceof Error ? err.message : 'db_error');
  }
}

export function sanitizeCsvOrFilename(name: string): string {
  return name.replace(/[^\w.\- ()]/g, '_').replace(/\.{2,}/g, '.').slice(0, 140) || 'file';
}
