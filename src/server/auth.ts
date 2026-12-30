import type { NextFunction, Request, Response } from 'express';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { sessions, users } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import {
  extractIpPrefix,
  isAllowedOrigin,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_TTL_MS,
} from '../utils/securityPolicy.ts';
import {
  createOpaqueToken,
  hashToken,
  logAudit,
  verifyTokenHashConstantTime,
} from './security.ts';

export interface AppUser {
  id: string;
  uid: string;
  email: string;
  name: string;
  title: string;
  department: string;
  avatarUrl: string | null;
  role: string;
  status: string;
  authProvider: string;
  emailVerified: boolean;
}

export interface ActiveSessionContext {
  id: string;
  user: AppUser;
  authMethod: string;
  csrfTokenHash: string | null;
  expiresAt: Date;
  lastSeenAt: Date;
}

export interface AuthRequest extends Request {
  appUser?: AppUser;
  authSessionId?: string;
  authSource?: 'cookie' | 'bearer';
  authTokenRaw?: string;
  authCsrfTokenHash?: string | null;
}

const DEFAULT_ADMIN_EMAIL = (process.env['ADMIN_EMAIL'] || 'gummadigayathriharish@gmail.com').toLowerCase();

export function setSessionCookie(res: Response, rawToken: string, maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000)): void {
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
    maxAge: maxAgeSeconds * 1000,
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
  });
}

/**
 * Issues a unified PostgreSQL-backed Meetup session (`mt_*`) with CSRF token,
 * absolute expiration (7d), idle tracking, and optional HTTP-only cookie delivery.
 */
export async function issueAppSession(params: {
  userId: string;
  authMethod: 'google' | 'password' | 'demo';
  userAgent?: string;
  ip?: string | null;
  res?: Response;
}): Promise<{ sessionId: string; rawToken: string; csrfToken: string; expiresAt: Date }> {
  const { raw: rawSuffix } = createOpaqueToken();
  const rawToken = `mt_${rawSuffix}`;
  const tokenHash = hashToken(rawToken);
  const { raw: csrfToken, hash: csrfTokenHash } = createOpaqueToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

  const [created] = await db
    .insert(sessions)
    .values({
      userId: params.userId,
      tokenHash,
      csrfTokenHash,
      authMethod: params.authMethod,
      userAgent: params.userAgent?.slice(0, 200) || null,
      ipPrefix: extractIpPrefix(params.ip),
      lastSeenAt: now,
      expiresAt,
    })
    .returning({ id: sessions.id });

  if (params.res) {
    setSessionCookie(params.res, rawToken);
  }

  // Opportunistically prune expired/revoked sessions without delaying auth latency
  const pruneBefore = new Date(now.getTime() - 24 * 3600 * 1000);
  db.delete(sessions)
    .where(lt(sessions.expiresAt, pruneBefore))
    .catch(() => {});

  return { sessionId: created.id, rawToken, csrfToken, expiresAt };
}

/**
 * Resolves a Meetup session strictly from a stored `mt_*` token hash, verifying:
 * - not revoked (`revokedAt IS NULL`)
 * - not past absolute expiration (`expiresAt > now`)
 * - not past idle timeout (`lastSeenAt > now - 24h`)
 * - owning user is not suspended
 */
export async function resolveMeetupSession(rawToken: string): Promise<ActiveSessionContext | null> {
  if (!rawToken || !rawToken.startsWith('mt_')) return null;

  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const idleCutoff = new Date(now.getTime() - SESSION_IDLE_TIMEOUT_MS);

  const rows = await db
    .select({
      sessionId: sessions.id,
      authMethod: sessions.authMethod,
      csrfTokenHash: sessions.csrfTokenHash,
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
      id: users.id,
      uid: users.uid,
      email: users.email,
      name: users.name,
      title: users.title,
      department: users.department,
      avatarUrl: users.avatarUrl,
      role: users.role,
      status: users.status,
      authProvider: users.authProvider,
      emailVerified: users.emailVerified,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, now),
        gt(sessions.lastSeenAt, idleCutoff),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row || row.status === 'suspended') return null;

  // Throttle lastSeenAt updates to every 5 minutes to avoid DB write amplification
  if (now.getTime() - row.lastSeenAt.getTime() > 5 * 60 * 1000) {
    db.update(sessions)
      .set({ lastSeenAt: now })
      .where(eq(sessions.id, row.sessionId))
      .catch(() => {});
  }

  return {
    id: row.sessionId,
    authMethod: row.authMethod,
    csrfTokenHash: row.csrfTokenHash,
    expiresAt: row.expiresAt,
    lastSeenAt: row.lastSeenAt,
    user: {
      id: row.id,
      uid: row.uid,
      email: row.email,
      name: row.name,
      title: row.title,
      department: row.department,
      avatarUrl: row.avatarUrl,
      role: row.role,
      status: row.status,
      authProvider: row.authProvider,
      emailVerified: row.emailVerified,
    },
  };
}

/**
 * Verifies a Firebase Google ID token strictly on the backend and upserts the
 * linked PostgreSQL user record. Never trusts client-supplied roles or UIDs.
 */
export async function verifyAndSyncFirebaseUser(idToken: string): Promise<AppUser | null> {
  if (!idToken || idToken.startsWith('mt_')) return null;

  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    if (!decoded.uid || !decoded.email) return null;

    const email = decoded.email.toLowerCase();
    const isInitialAdmin = email === DEFAULT_ADMIN_EMAIL;
    const displayName = decoded.name || email.split('@')[0];

    const existing = await db
      .select({
        id: users.id,
        uid: users.uid,
        email: users.email,
        name: users.name,
        title: users.title,
        department: users.department,
        avatarUrl: users.avatarUrl,
        role: users.role,
        status: users.status,
        authProvider: users.authProvider,
        emailVerified: users.emailVerified,
      })
      .from(users)
      .where(eq(users.uid, decoded.uid))
      .limit(1);

    if (existing[0]) {
      if (existing[0].status === 'suspended') return null;
      await db
        .update(users)
        .set({
          lastLoginAt: new Date(),
          ...(isInitialAdmin && existing[0].role !== 'admin' ? { role: 'admin' } : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.id, existing[0].id));
      return isInitialAdmin ? { ...existing[0], role: 'admin' } : existing[0];
    }

    // Refuse to hijack an existing password account via unlinked Google email
    const existingByEmail = await db
      .select({ id: users.id, uid: users.uid, authProvider: users.authProvider, status: users.status })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (existingByEmail[0] && existingByEmail[0].authProvider === 'password') {
      if (!decoded.email_verified) return null;
      if (existingByEmail[0].status === 'suspended') return null;
    }

    const inserted = await db
      .insert(users)
      .values({
        uid: decoded.uid,
        email,
        name: displayName,
        avatarUrl: decoded.picture || null,
        role: isInitialAdmin ? 'admin' : 'host',
        authProvider: 'google',
        emailVerified: Boolean(decoded.email_verified ?? true),
        lastLoginAt: new Date(),
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          lastLoginAt: new Date(),
          updatedAt: new Date(),
        },
      })
      .returning({
        id: users.id,
        uid: users.uid,
        email: users.email,
        name: users.name,
        title: users.title,
        department: users.department,
        avatarUrl: users.avatarUrl,
        role: users.role,
        status: users.status,
        authProvider: users.authProvider,
        emailVerified: users.emailVerified,
      });

    return inserted[0] ?? null;
  } catch (err) {
    console.warn('Firebase token verification rejected:', err instanceof Error ? err.name : 'invalid_token');
    return null;
  }
}

export async function resolveUserFromToken(rawToken: string): Promise<AppUser | null> {
  if (!rawToken) return null;
  if (rawToken.startsWith('mt_')) {
    const sess = await resolveMeetupSession(rawToken);
    return sess?.user ?? null;
  }
  return verifyAndSyncFirebaseUser(rawToken);
}

export async function resolveSessionFromCookieHeader(
  cookieHeader: string | undefined,
): Promise<ActiveSessionContext | null> {
  const cookies = parseCookieHeader(cookieHeader);
  const raw = cookies[SESSION_COOKIE_NAME];
  if (!raw || !raw.startsWith('mt_')) return null;
  return resolveMeetupSession(raw);
}

export async function revokeSessionById(sessionId: string, userId: string): Promise<boolean> {
  const updated = await db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });
  return updated.length > 0;
}

export async function revokeAllUserSessions(userId: string, exceptSessionId?: string): Promise<void> {
  const now = new Date();
  if (exceptSessionId) {
    const rows = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
    for (const row of rows) {
      if (row.id !== exceptSessionId) {
        await db.update(sessions).set({ revokedAt: now }).where(eq(sessions.id, row.id));
      }
    }
    return;
  }
  await db
    .update(sessions)
    .set({ revokedAt: now })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function verifySameOriginHeader(req: Request): boolean {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const referer = typeof req.headers.referer === 'string' ? req.headers.referer : undefined;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;

  if (origin) {
    return isAllowedOrigin(origin, host, process.env['APP_URL']);
  }
  if (referer) {
    try {
      return isAllowedOrigin(new URL(referer).origin, host, process.env['APP_URL']);
    } catch {
      return false;
    }
  }
  // Allow non-browser API clients only when explicitly using Authorization Bearer header
  return false;
}

export function requireOriginForAuthCookie(req: Request, res: Response, next: NextFunction): void {
  if (!MUTATING_METHODS.has(req.method)) {
    next();
    return;
  }
  const hasOriginOrReferer = Boolean(req.headers.origin || req.headers.referer);
  if (hasOriginOrReferer && !verifySameOriginHeader(req)) {
    res.status(403).json({ error: 'Cross-origin request rejected.', code: 'CSRF_ORIGIN_INVALID' });
    return;
  }
  next();
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    // 1) Preferred unified path: HTTP-only `meetup_session` cookie
    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE_NAME];
    if (cookieToken && cookieToken.startsWith('mt_')) {
      const sess = await resolveMeetupSession(cookieToken);
      if (!sess) {
        clearSessionCookie(res);
        res.status(401).json({ error: 'Invalid, revoked, or expired session.' });
        return;
      }

      // Enforce Origin + CSRF token on all state-changing cookie-authenticated requests
      if (MUTATING_METHODS.has(req.method)) {
        const originOk = verifySameOriginHeader(req);
        const csrfHeader = typeof req.headers['x-csrf-token'] === 'string' ? req.headers['x-csrf-token'] : '';
        const csrfOk = sess.csrfTokenHash
          ? verifyTokenHashConstantTime(csrfHeader, sess.csrfTokenHash)
          : false;

        if (!originOk || !csrfOk) {
          await logAudit({
            actorId: sess.user.id,
            actorEmail: sess.user.email,
            action: 'auth.csrf_rejected',
            resourceType: 'session',
            resourceId: sess.id,
            metadata: { path: req.path, method: req.method, originOk, csrfOk },
          });
          res.status(403).json({
            error: 'CSRF verification failed. Refresh the page and retry.',
            code: 'CSRF_INVALID',
          });
          return;
        }
      }

      req.appUser = sess.user;
      req.authSessionId = sess.id;
      req.authSource = 'cookie';
      req.authTokenRaw = cookieToken;
      req.authCsrfTokenHash = sess.csrfTokenHash;
      next();
      return;
    }

    // 2) Fallback: Authorization: Bearer (used strictly for Firebase token exchange or programmatic API tests)
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const raw = header.slice('Bearer '.length).trim();
    if (!raw) {
      res.status(401).json({ error: 'Authentication token is empty.' });
      return;
    }

    if (raw.startsWith('mt_')) {
      const sess = await resolveMeetupSession(raw);
      if (!sess) {
        res.status(401).json({ error: 'Invalid, revoked, or expired session.' });
        return;
      }
      req.appUser = sess.user;
      req.authSessionId = sess.id;
      req.authSource = 'bearer';
      req.authTokenRaw = raw;
      req.authCsrfTokenHash = sess.csrfTokenHash;
      next();
      return;
    }

    const user = await verifyAndSyncFirebaseUser(raw);
    if (!user) {
      res.status(401).json({ error: 'Invalid or expired identity token.' });
      return;
    }
    req.appUser = user;
    req.authSource = 'bearer';
    req.authTokenRaw = raw;
    next();
  } catch (err) {
    console.error('Auth middleware error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({ error: 'Unable to verify session right now.' });
  }
}

export async function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  if (!req.appUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.appUser.role !== 'admin') {
    await logAudit({
      actorId: req.appUser.id,
      actorEmail: req.appUser.email,
      action: 'admin.access_denied',
      resourceType: 'admin_route',
      metadata: { path: req.path, method: req.method },
    });
    res.status(403).json({ error: 'Administrator access required.' });
    return;
  }
  next();
}
