import fs from 'node:fs';
import { Router, type Response } from 'express';
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import type { Server as SocketIOServer } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { db, getDatabaseTransportSummary } from '../db/index.ts';
import {
  abuseReports,
  aiJobs,
  aiMeetingNotes,
  aiNoteVersions,
  auditLogs,
  chatMessages,
  consentEvents,
  meetingActionItems,
  meetingInvitations,
  meetingParticipants,
  meetings,
  meetingTranscripts,
  noteShares,
  notifications,
  sessions,
  sharedFiles,
  transcriptSegments,
  transcriptSpeakers,
  transcriptionConsents,
  users,
  whiteboardOperations,
  whiteboards,
  whiteboardSnapshots,
  workspaceInvitations,
  workspaceMembers,
  workspaces,
} from '../db/schema.ts';
import {
  buildPaginationParams,
  computeIdempotencyKey,
  computeRetentionPurgeDate,
  sanitizeSlug,
} from '../utils/aiPolicy.ts';
import {
  generateMeetingCode,
  MAX_UPLOAD_BYTES,
  normalizeMeetingCode,
  validateUploadMeta,
} from '../utils/meetupLogic.ts';
import {
  canAccessFile,
  canAccessNote,
  canAccessWhiteboard,
  ensureUserWorkspace,
  getMeetingAccess,
  getUserWorkspaces,
  getWorkspaceMembership,
  isUuid,
} from './access.ts';
import {
  cancelPendingMeetingAiJobs,
  checkMeetingConsentGate,
  compactWhiteboardNow,
  createNoteVersionSnapshot,
  enqueueAiJob,
  ensureTranscriptRecord,
  executeGenerateNotesJob,
  formatJobPublic,
  loadWhiteboardState,
  recordConsentEvent,
  runAudioTranscriptionWithGemini,
  upsertSpeakerAndPersistSegments,
} from './aiPipeline.ts';
import { isSmtpConfigured, sendMeetingNotesEmail } from './mailer.ts';
import {
  clearSessionCookie,
  issueAppSession,
  requireAdmin,
  requireAuth,
  requireOriginForAuthCookie,
  revokeAllUserSessions,
  revokeSessionById,
  verifyAndSyncFirebaseUser,
  type AppUser,
  type AuthRequest,
} from './auth.ts';
import {
  createLiveKitParticipantToken,
  ensureLiveKitRoom,
  isLiveKitConfigured,
} from './livekit.ts';
import { logEvent } from './logger.ts';
import type { HostPresenceStatus, RoomRole } from '../utils/meetingRoomLogic.ts';
import {
  buildStrongPasswordCheck,
  evaluateAccountLockout,
  SESSION_IDLE_TIMEOUT_MS,
} from '../utils/securityPolicy.ts';
import {
  createOpaqueToken,
  ensureUploadRoot,
  hashPassword,
  hashToken,
  inspectUploadedFileContent,
  logAudit,
  resolveSafeUploadPath,
  sanitizeCsvOrFilename,
  verifyPassword,
} from './security.ts';
import { DEMO_AVATARS, ensureDemoWorkspaceData } from './seed.ts';

const isProduction = process.env['NODE_ENV'] === 'production';
const allowPreviewAuthTokens = !isProduction && process.env['ALLOW_PREVIEW_AUTH_TOKENS'] !== 'false';

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'video/webm',
]);
const ALLOWED_AUDIO_EXTS = new Set(['.mp3', '.wav', '.webm', '.m4a', '.ogg', '.mp4']);

function isAllowedAudioFile(file: Express.Multer.File): boolean {
  const lower = (file.originalname || '').toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';
  const mime = (file.mimetype || '').split(';')[0].trim().toLowerCase();
  return ALLOWED_AUDIO_MIMES.has(mime) || ALLOWED_AUDIO_EXTS.has(ext);
}

async function getAccessibleMeetingIds(user: AppUser): Promise<string[]> {
  const [hosted, participated] = await Promise.all([
    db.select({ id: meetings.id }).from(meetings).where(eq(meetings.hostId, user.id)),
    db
      .select({ meetingId: meetingParticipants.meetingId })
      .from(meetingParticipants)
      .where(
        or(
          eq(meetingParticipants.userId, user.id),
          eq(meetingParticipants.email, user.email.toLowerCase()),
        ),
      ),
  ]);
  const ids = new Set<string>();
  for (const h of hosted) ids.add(h.id);
  for (const p of participated) ids.add(p.meetingId);
  return Array.from(ids);
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, ensureUploadRoot()),
  filename: (_req, file, cb) => {
    const clean = sanitizeCsvOrFilename(file.originalname);
    cb(null, `${uuidv4()}-${clean}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => {
    const check = validateUploadMeta(file.originalname, 1);
    if (!check.ok) {
      cb(new Error(check.error || 'Unsupported file type.'));
      return;
    }
    cb(null, true);
  },
});

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

function handleRouteError(res: Response, err: unknown, fallback: string): void {
  console.error(fallback, err);
  res.status(500).json({ error: fallback });
}

const authStrictLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please wait before trying again.' },
});

const authResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many reset or verification requests. Please wait before trying again.' },
});

async function issueCsrfForExistingSession(sessionId: string): Promise<string> {
  const { raw, hash } = createOpaqueToken();
  await db.update(sessions).set({ csrfTokenHash: hash }).where(eq(sessions.id, sessionId));
  return raw;
}

function extractInteractionText(interaction: unknown): string {
  if (!interaction || typeof interaction !== 'object') return '';
  const obj = interaction as {
    output_text?: unknown;
    outputs?: Array<{ text?: unknown; type?: unknown }>;
  };
  if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text.trim();
  }
  if (Array.isArray(obj.outputs)) {
    const joined = obj.outputs
      .map((item) => (item && typeof item.text === 'string' ? item.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim();
    if (joined) return joined;
  }
  return '';
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
  }
  return trimmed;
}

function isTransientGeminiError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { status?: number }).status;
  const msg = String((err as { message?: string }).message || '').toLowerCase();
  return (
    status === 503 ||
    status === 429 ||
    status === 500 ||
    msg.includes('high demand') ||
    msg.includes('service_unavailable') ||
    msg.includes('temporarily') ||
    msg.includes('overloaded')
  );
}

export interface RoomLifecycleController {
  markExplicitEnd: (code: string) => Promise<void>;
  syncParticipantRole: (code: string, userId: string, role: RoomRole) => void;
  getRoomMeta: (code: string) => {
    status: HostPresenceStatus;
    graceUntilMs: number | null;
    actingHostUserId: string | null;
    hostName: string;
  } | null;
}

export function createApiRouter(io: SocketIOServer, roomLifecycle?: RoomLifecycleController): Router {
  const router = Router();

  // ---------------- Health Checks (Liveness & Readiness) ----------------
  router.get('/health/live', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/health/ready', async (_req, res) => {
    const start = Date.now();
    let dbOk = false;
    let dbLatencyMs = 0;
    try {
      await db.execute(sql`SELECT 1`);
      dbOk = true;
      dbLatencyMs = Date.now() - start;
    } catch (err) {
      dbLatencyMs = Date.now() - start;
      logEvent('error', 'health.db_unreachable', { error: err instanceof Error ? err.message : 'db_error' });
    }

    const status = dbOk ? 'ready' : 'degraded';
    res.status(dbOk ? 200 : 503).json({
      status,
      checks: {
        database: { ok: dbOk, latencyMs: dbLatencyMs },
        gemini: { configured: Boolean(process.env['GEMINI_API_KEY']) },
        livekit: { configured: isLiveKitConfigured() },
        s3: { configured: Boolean(process.env['S3_ENDPOINT'] && process.env['S3_BUCKET'] && process.env['S3_ACCESS_KEY_ID']) },
        redis: { configured: Boolean(process.env['REDIS_URL']) },
        smtp: { configured: isSmtpConfigured() },
        sessionSecret: { configured: Boolean(process.env['SESSION_SECRET'] && process.env['SESSION_SECRET'].length >= 32) },
      },
      timestamp: new Date().toISOString(),
    });
  });

  // ---------------- System Capabilities (Non-secret booleans) ----------------
  router.get('/system/capabilities', (_req, res) => {
    const dbTransport = getDatabaseTransportSummary();
    res.json({
      livekitConfigured: isLiveKitConfigured(),
      s3Configured: Boolean(
        process.env['S3_ENDPOINT'] &&
          process.env['S3_BUCKET'] &&
          process.env['S3_ACCESS_KEY_ID'],
      ),
      redisConfigured: Boolean(process.env['REDIS_URL']),
      geminiConfigured: Boolean(process.env['GEMINI_API_KEY']),
      smtpConfigured: isSmtpConfigured(),
      transportEncryption: 'WebRTC DTLS-SRTP',
      e2eeStatus: 'not_enabled_for_multi_party_sfu',
      passwordHashAlgorithm: 'argon2id',
      sessionCookiePolicy: 'HttpOnly; Secure; SameSite=None; Partitioned',
      databaseTransport: dbTransport.mode,
      databaseTlsEnabled: dbTransport.sslEnabled,
    });
  });

  // ---------------- Multi-Tenant Workspaces ----------------
  router.get('/workspaces', requireAuth, async (req: AuthRequest, res) => {
    try {
      const u = req.appUser!;
      await ensureUserWorkspace(u);
      const list = await getUserWorkspaces(u.id);
      res.json({ workspaces: list });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load workspaces.');
    }
  });

  router.post('/workspaces', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(80),
      retentionDays: z.number().int().min(7).max(730).optional(),
      transcriptRetentionDays: z.number().int().min(7).max(730).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid workspace details.' });
      return;
    }

    try {
      const u = req.appUser!;
      const created = await db.transaction(async (tx) => {
        const slug = `${sanitizeSlug(parsed.data.name)}-${Math.random().toString(36).slice(2, 6)}`;
        const [ws] = await tx
          .insert(workspaces)
          .values({
            slug,
            name: parsed.data.name,
            ownerId: u.id,
            plan: 'free',
            retentionDays: parsed.data.retentionDays ?? 90,
            transcriptRetentionDays: parsed.data.transcriptRetentionDays ?? 90,
          })
          .returning();
        await tx.insert(workspaceMembers).values({
          workspaceId: ws.id,
          userId: u.id,
          role: 'owner',
          status: 'active',
        });
        return ws;
      });

      await logAudit({
        workspaceId: created.id,
        actorId: u.id,
        actorEmail: u.email,
        action: 'workspace.create',
        resourceType: 'workspace',
        resourceId: created.id,
        metadata: { name: created.name },
      });

      res.status(201).json({
        workspace: {
          ...created,
          role: 'owner',
        },
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to create workspace.');
    }
  });

  router.patch('/workspaces/:id', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(80).optional(),
      retentionDays: z.number().int().min(7).max(730).optional(),
      transcriptRetentionDays: z.number().int().min(7).max(730).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid workspace update.' });
      return;
    }

    try {
      const wsId = String(req.params['id']);
      if (!isUuid(wsId)) {
        res.status(400).json({ error: 'Invalid workspace ID.' });
        return;
      }
      const membership = await getWorkspaceMembership(req.appUser!, wsId);
      if (!membership.workspace) {
        res.status(404).json({ error: 'Workspace not found.' });
        return;
      }
      if (!membership.canManage) {
        res.status(403).json({ error: 'Only workspace owners or admins can update workspace settings.' });
        return;
      }

      const [updated] = await db
        .update(workspaces)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(eq(workspaces.id, wsId))
        .returning();

      await logAudit({
        workspaceId: wsId,
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'workspace.update',
        resourceType: 'workspace',
        resourceId: wsId,
        metadata: parsed.data,
      });

      res.json({ workspace: { ...updated, role: membership.role } });
    } catch (err) {
      handleRouteError(res, err, 'Failed to update workspace.');
    }
  });

  router.get('/workspaces/:id/members', requireAuth, async (req: AuthRequest, res) => {
    try {
      const wsId = String(req.params['id']);
      if (!isUuid(wsId)) {
        res.status(400).json({ error: 'Invalid workspace ID.' });
        return;
      }
      const membership = await getWorkspaceMembership(req.appUser!, wsId);
      if (!membership.workspace) {
        res.status(404).json({ error: 'Workspace not found.' });
        return;
      }
      if (!membership.canAccess) {
        res.status(403).json({ error: 'Not authorized to view this workspace.' });
        return;
      }

      const [members, invitations] = await Promise.all([
        db
          .select({
            id: workspaceMembers.id,
            userId: workspaceMembers.userId,
            role: workspaceMembers.role,
            status: workspaceMembers.status,
            joinedAt: workspaceMembers.joinedAt,
            name: users.name,
            email: users.email,
            avatarUrl: users.avatarUrl,
            title: users.title,
          })
          .from(workspaceMembers)
          .innerJoin(users, eq(workspaceMembers.userId, users.id))
          .where(and(eq(workspaceMembers.workspaceId, wsId), eq(workspaceMembers.status, 'active')))
          .orderBy(asc(workspaceMembers.joinedAt)),
        membership.canManage
          ? db
              .select({
                id: workspaceInvitations.id,
                email: workspaceInvitations.email,
                role: workspaceInvitations.role,
                status: workspaceInvitations.status,
                expiresAt: workspaceInvitations.expiresAt,
                createdAt: workspaceInvitations.createdAt,
              })
              .from(workspaceInvitations)
              .where(and(eq(workspaceInvitations.workspaceId, wsId), eq(workspaceInvitations.status, 'pending')))
              .orderBy(desc(workspaceInvitations.createdAt))
          : Promise.resolve([]),
      ]);

      res.json({ members, invitations });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load workspace members.');
    }
  });

  router.post('/workspaces/:id/invitations', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      email: z.string().trim().email().max(160),
      role: z.enum(['admin', 'member', 'guest']).default('member'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid invite email is required.' });
      return;
    }

    try {
      const wsId = String(req.params['id']);
      if (!isUuid(wsId)) {
        res.status(400).json({ error: 'Invalid workspace ID.' });
        return;
      }
      const membership = await getWorkspaceMembership(req.appUser!, wsId);
      if (!membership.workspace) {
        res.status(404).json({ error: 'Workspace not found.' });
        return;
      }
      if (!membership.canManage) {
        res.status(403).json({ error: 'Only workspace owners or admins can invite members.' });
        return;
      }

      const { raw, hash } = createOpaqueToken();
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      const [invite] = await db
        .insert(workspaceInvitations)
        .values({
          workspaceId: wsId,
          email: parsed.data.email.toLowerCase(),
          role: parsed.data.role,
          invitedBy: req.appUser!.id,
          tokenHash: hash,
          status: 'pending',
          expiresAt,
        })
        .returning({
          id: workspaceInvitations.id,
          email: workspaceInvitations.email,
          role: workspaceInvitations.role,
          status: workspaceInvitations.status,
          expiresAt: workspaceInvitations.expiresAt,
        });

      await logAudit({
        workspaceId: wsId,
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'workspace.invite',
        resourceType: 'workspace_invitation',
        resourceId: invite.id,
        metadata: { role: parsed.data.role },
      });

      res.status(201).json({
        invitation: invite,
        ...(allowPreviewAuthTokens ? { previewInviteToken: raw } : {}),
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to create workspace invitation.');
    }
  });

  router.post('/workspaces/invitations/accept', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({ token: z.string().trim().min(10).max(200) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid invitation token is required.' });
      return;
    }

    try {
      const tokenHash = hashToken(parsed.data.token);
      const [invite] = await db
        .select()
        .from(workspaceInvitations)
        .where(
          and(
            eq(workspaceInvitations.tokenHash, tokenHash),
            eq(workspaceInvitations.status, 'pending'),
            gt(workspaceInvitations.expiresAt, new Date()),
          ),
        )
        .limit(1);

      if (!invite) {
        res.status(404).json({ error: 'Invitation is invalid or has expired.' });
        return;
      }
      if (invite.email.toLowerCase() !== req.appUser!.email.toLowerCase()) {
        res.status(403).json({ error: 'This invitation was issued to a different email address.' });
        return;
      }

      await db.transaction(async (tx) => {
        await tx
          .insert(workspaceMembers)
          .values({
            workspaceId: invite.workspaceId,
            userId: req.appUser!.id,
            role: invite.role,
            status: 'active',
          })
          .onConflictDoNothing();
        await tx
          .update(workspaceInvitations)
          .set({ status: 'accepted', acceptedAt: new Date() })
          .where(eq(workspaceInvitations.id, invite.id));
      });

      const list = await getUserWorkspaces(req.appUser!.id);
      const joined = list.find((w) => w.id === invite.workspaceId) ?? null;
      res.json({ ok: true, workspace: joined });
    } catch (err) {
      handleRouteError(res, err, 'Failed to accept workspace invitation.');
    }
  });

  router.delete('/workspaces/:id/members/:memberId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const wsId = String(req.params['id']);
      const memberId = String(req.params['memberId']);
      if (!isUuid(wsId) || !isUuid(memberId)) {
        res.status(400).json({ error: 'Invalid workspace or member ID.' });
        return;
      }
      const membership = await getWorkspaceMembership(req.appUser!, wsId);
      if (!membership.workspace) {
        res.status(404).json({ error: 'Workspace not found.' });
        return;
      }
      if (!membership.canManage) {
        res.status(403).json({ error: 'Only workspace owners or admins can remove members.' });
        return;
      }

      const [target] = await db
        .select()
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.id, memberId), eq(workspaceMembers.workspaceId, wsId)))
        .limit(1);
      if (!target) {
        res.status(404).json({ error: 'Member not found.' });
        return;
      }
      if (target.role === 'owner') {
        res.status(400).json({ error: 'Workspace owner cannot be removed.' });
        return;
      }

      await db.delete(workspaceMembers).where(eq(workspaceMembers.id, memberId));
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Failed to remove workspace member.');
    }
  });

  // ---------------- Auth Routes (Unified HTTP-Only Sessions + Argon2id) ----------------
  router.post('/auth/register', authStrictLimiter, requireOriginForAuthCookie, async (req, res) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(80),
      email: z.string().trim().email().max(160),
      password: z.string().min(8).max(128),
      title: z.string().trim().max(80).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data.' });
      return;
    }

    const pwCheck = buildStrongPasswordCheck(parsed.data.password);
    if (!pwCheck.valid) {
      res.status(400).json({ error: pwCheck.error });
      return;
    }

    try {
      const email = parsed.data.email.toLowerCase();
      const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
      if (existing.length > 0) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const verifyToken = createOpaqueToken().raw.slice(0, 24);
      const passwordHash = await hashPassword(parsed.data.password);
      const [created] = await db
        .insert(users)
        .values({
          uid: `local-${uuidv4()}`,
          email,
          name: parsed.data.name,
          title: parsed.data.title || 'Team Member',
          passwordHash,
          role: 'host',
          status: 'active',
          authProvider: 'password',
          emailVerified: false,
          verificationToken: hashToken(verifyToken),
          verificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          lastLoginAt: new Date(),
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

      await ensureDemoWorkspaceData(created.id, created.name, created.email);
      const sess = await issueAppSession({
        userId: created.id,
        authMethod: 'password',
        userAgent: req.headers['user-agent'],
        ip: req.ip,
        res,
      });
      await logAudit({
        actorId: created.id,
        actorEmail: created.email,
        action: 'auth.register',
        resourceType: 'user',
        resourceId: created.id,
      });

      res.status(201).json({
        csrfToken: sess.csrfToken,
        user: created,
        ...(allowPreviewAuthTokens ? { verificationPreviewToken: verifyToken } : {}),
      });
    } catch (err) {
      handleRouteError(res, err, 'Unable to create account.');
    }
  });

  router.post('/auth/login', authStrictLimiter, requireOriginForAuthCookie, async (req, res) => {
    const schema = z.object({
      email: z.string().trim().email(),
      password: z.string().min(1).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid email and password.' });
      return;
    }

    try {
      const email = parsed.data.email.toLowerCase();
      const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
      const user = rows[0];
      const now = new Date();

      if (user?.lockedUntil && user.lockedUntil > now) {
        const retrySec = Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 1000);
        res.status(423).json({
          error: `Account temporarily locked due to repeated failed attempts. Try again in ${Math.max(1, Math.ceil(retrySec / 60))} minute(s).`,
          code: 'ACCOUNT_LOCKED',
        });
        return;
      }

      const check = await verifyPassword(parsed.data.password, user?.passwordHash);
      if (!user || !check.valid) {
        if (user && user.authProvider === 'password') {
          const lockout = evaluateAccountLockout(user.failedLoginAttempts ?? 0, now.getTime());
          await db
            .update(users)
            .set({
              failedLoginAttempts: lockout.failedAttempts,
              lockedUntil: lockout.lockedUntil,
              updatedAt: now,
            })
            .where(eq(users.id, user.id));
          await logAudit({
            actorId: user.id,
            actorEmail: user.email,
            action: lockout.justLocked ? 'auth.account_locked' : 'auth.login_failed',
            resourceType: 'user',
            resourceId: user.id,
            metadata: { failedAttempts: lockout.failedAttempts },
          });
          if (lockout.justLocked) {
            res.status(423).json({
              error: 'Too many failed sign-in attempts. Account locked for 15 minutes.',
              code: 'ACCOUNT_LOCKED',
            });
            return;
          }
        }
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      if (user.status === 'suspended') {
        res.status(403).json({ error: 'This account has been suspended.' });
        return;
      }

      // Reset lockout counters & transparently upgrade legacy scrypt hashes to Argon2id
      const upgradePatch: Partial<typeof users.$inferInsert> = {
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: now,
        updatedAt: now,
      };
      if (check.needsRehash) {
        upgradePatch.passwordHash = await hashPassword(parsed.data.password);
      }
      await db.update(users).set(upgradePatch).where(eq(users.id, user.id));

      const sess = await issueAppSession({
        userId: user.id,
        authMethod: 'password',
        userAgent: req.headers['user-agent'],
        ip: req.ip,
        res,
      });
      await logAudit({
        actorId: user.id,
        actorEmail: user.email,
        action: 'auth.login',
        resourceType: 'user',
        resourceId: user.id,
        metadata: { hashUpgraded: check.needsRehash },
      });

      res.json({
        csrfToken: sess.csrfToken,
        user: {
          id: user.id,
          uid: user.uid,
          email: user.email,
          name: user.name,
          title: user.title,
          department: user.department,
          avatarUrl: user.avatarUrl,
          role: user.role,
          status: user.status,
          authProvider: user.authProvider,
          emailVerified: user.emailVerified,
        },
      });
    } catch (err) {
      handleRouteError(res, err, 'Unable to sign in right now.');
    }
  });

  // Clearly-labeled development sandbox demo accounts (isolated from Google users)
  router.post('/auth/demo', authStrictLimiter, requireOriginForAuthCookie, async (req, res) => {
    const schema = z.object({
      persona: z.enum(['host', 'admin']).optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    const persona = parsed.success && parsed.data.persona ? parsed.data.persona : 'host';

    const email = persona === 'admin' ? 'admin@meetup.demo' : 'maya.lin@meetup.demo';
    const name = persona === 'admin' ? 'Maya Lin (Demo Admin)' : 'Maya Lin';
    const uid = persona === 'admin' ? 'demo-account-admin' : 'demo-account-host';
    const role = persona === 'admin' ? 'admin' : 'host';

    try {
      const existing = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
      let user = existing[0];
      if (!user) {
        const inserted = await db
          .insert(users)
          .values({
            uid,
            email,
            name,
            title: persona === 'admin' ? 'Workspace Administrator' : 'Director of Product',
            department: persona === 'admin' ? 'Security & IT' : 'Product',
            avatarUrl: DEMO_AVATARS.maya,
            role,
            status: 'active',
            authProvider: 'demo',
            emailVerified: true,
            lastLoginAt: new Date(),
          })
          .onConflictDoUpdate({
            target: users.uid,
            set: { updatedAt: new Date() },
          })
          .returning();
        user = inserted[0];
      }

      await ensureDemoWorkspaceData(user.id, user.name, user.email);
      const sess = await issueAppSession({
        userId: user.id,
        authMethod: 'demo',
        userAgent: req.headers['user-agent'],
        ip: req.ip,
        res,
      });
      await logAudit({
        actorId: user.id,
        actorEmail: user.email,
        action: 'auth.demo_session',
        resourceType: 'user',
        resourceId: user.id,
        metadata: { persona },
      });

      res.json({
        csrfToken: sess.csrfToken,
        user: {
          id: user.id,
          uid: user.uid,
          email: user.email,
          name: user.name,
          title: user.title,
          department: user.department,
          avatarUrl: user.avatarUrl,
          role: user.role,
          status: user.status,
          authProvider: user.authProvider,
          emailVerified: user.emailVerified,
        },
      });
    } catch (err) {
      handleRouteError(res, err, 'Unable to start demo workspace.');
    }
  });

  // Exchange a verified Firebase Google ID token for a unified HTTP-only Meetup session cookie
  router.post('/auth/google-session', authStrictLimiter, requireOriginForAuthCookie, async (req, res) => {
    const header = req.headers.authorization;
    const bodyToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    const rawIdToken =
      header && header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : bodyToken;
    if (!rawIdToken) {
      res.status(401).json({ error: 'Firebase identity token is required.' });
      return;
    }

    try {
      const user = await verifyAndSyncFirebaseUser(rawIdToken);
      if (!user) {
        res.status(401).json({ error: 'Invalid or expired Google identity token.' });
        return;
      }

      await ensureDemoWorkspaceData(user.id, user.name, user.email);
      const sess = await issueAppSession({
        userId: user.id,
        authMethod: 'google',
        userAgent: req.headers['user-agent'],
        ip: req.ip,
        res,
      });
      await logAudit({
        actorId: user.id,
        actorEmail: user.email,
        action: 'auth.google_signin',
        resourceType: 'user',
        resourceId: user.id,
      });
      res.json({ user, csrfToken: sess.csrfToken });
    } catch (err) {
      handleRouteError(res, err, 'Failed to establish Google session.');
    }
  });

  // Backward-compatible alias issuing unified HTTP-only cookie
  router.post('/auth/google-sync', requireAuth, async (req: AuthRequest, res) => {
    try {
      const u = req.appUser!;
      await ensureDemoWorkspaceData(u.id, u.name, u.email);
      let csrfToken: string | undefined;
      if (!req.authSessionId) {
        const sess = await issueAppSession({
          userId: u.id,
          authMethod: 'google',
          userAgent: req.headers['user-agent'],
          ip: req.ip,
          res,
        });
        csrfToken = sess.csrfToken;
      } else {
        csrfToken = await issueCsrfForExistingSession(req.authSessionId);
      }
      await logAudit({
        actorId: u.id,
        actorEmail: u.email,
        action: 'auth.google_signin',
        resourceType: 'user',
        resourceId: u.id,
      });
      res.json({ user: u, csrfToken });
    } catch (err) {
      handleRouteError(res, err, 'Failed to sync Google account.');
    }
  });

  router.post('/auth/logout', requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.authSessionId) {
        await revokeSessionById(req.authSessionId, req.appUser!.id);
      }
      await logAudit({
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'auth.logout',
        resourceType: 'session',
        resourceId: req.authSessionId ?? null,
      });
      clearSessionCookie(res);
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Unable to sign out cleanly.');
    }
  });

  router.post('/auth/logout-all', requireAuth, async (req: AuthRequest, res) => {
    try {
      await revokeAllUserSessions(req.appUser!.id);
      await logAudit({
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'auth.logout_all',
        resourceType: 'user',
        resourceId: req.appUser!.id,
      });
      clearSessionCookie(res);
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Unable to revoke all sessions.');
    }
  });

  router.get('/auth/sessions', requireAuth, async (req: AuthRequest, res) => {
    try {
      const now = new Date();
      const idleCutoff = new Date(now.getTime() - SESSION_IDLE_TIMEOUT_MS);
      const rows = await db
        .select({
          id: sessions.id,
          authMethod: sessions.authMethod,
          userAgent: sessions.userAgent,
          ipPrefix: sessions.ipPrefix,
          lastSeenAt: sessions.lastSeenAt,
          expiresAt: sessions.expiresAt,
          createdAt: sessions.createdAt,
        })
        .from(sessions)
        .where(
          and(
            eq(sessions.userId, req.appUser!.id),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, now),
            gt(sessions.lastSeenAt, idleCutoff),
          ),
        )
        .orderBy(desc(sessions.lastSeenAt));

      res.json({
        sessions: rows.map((s) => ({
          ...s,
          current: s.id === req.authSessionId,
        })),
      });
    } catch (err) {
      handleRouteError(res, err, 'Unable to load active sessions.');
    }
  });

  router.delete('/auth/sessions/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid session ID.' });
        return;
      }
      const revoked = await revokeSessionById(id, req.appUser!.id);
      if (!revoked) {
        res.status(404).json({ error: 'Active session not found.' });
        return;
      }
      if (id === req.authSessionId) {
        clearSessionCookie(res);
      }
      await logAudit({
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'auth.session_revoked',
        resourceType: 'session',
        resourceId: id,
      });
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Unable to revoke session.');
    }
  });

  router.post('/auth/forgot-password', authResetLimiter, requireOriginForAuthCookie, async (req, res) => {
    const schema = z.object({ email: z.string().trim().email() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }

    try {
      const email = parsed.data.email.toLowerCase();
      const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
      if (rows[0] && rows[0].authProvider === 'password') {
        const token = createOpaqueToken().raw.slice(0, 24);
        await db
          .update(users)
          .set({
            resetToken: hashToken(token),
            resetExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
            updatedAt: new Date(),
          })
          .where(eq(users.id, rows[0].id));
        await logAudit({
          actorId: rows[0].id,
          actorEmail: rows[0].email,
          action: 'auth.password_reset_requested',
          resourceType: 'user',
          resourceId: rows[0].id,
        });
        res.json({
          message: allowPreviewAuthTokens
            ? 'Password reset instructions generated. In this preview environment without outbound SMTP, use the reset code below.'
            : 'If an email/password account matches that address, reset instructions are ready.',
          ...(allowPreviewAuthTokens ? { previewResetToken: token } : {}),
        });
        return;
      }
      res.json({
        message: 'If an email/password account matches that address, reset instructions are ready.',
      });
    } catch (err) {
      handleRouteError(res, err, 'Unable to process password reset request.');
    }
  });

  router.post('/auth/reset-password', authResetLimiter, requireOriginForAuthCookie, async (req, res) => {
    const schema = z.object({
      token: z.string().trim().min(6),
      newPassword: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid reset code and a password of at least 8 characters.' });
      return;
    }
    const pwCheck = buildStrongPasswordCheck(parsed.data.newPassword);
    if (!pwCheck.valid) {
      res.status(400).json({ error: pwCheck.error });
      return;
    }

    try {
      const hashed = hashToken(parsed.data.token);
      const rows = await db.select().from(users).where(eq(users.resetToken, hashed)).limit(1);
      const user = rows[0];
      if (!user || !user.resetExpiresAt || user.resetExpiresAt < new Date()) {
        res.status(400).json({ error: 'Reset code is invalid or expired.' });
        return;
      }

      const newHash = await hashPassword(parsed.data.newPassword);
      await db
        .update(users)
        .set({
          passwordHash: newHash,
          resetToken: null,
          resetExpiresAt: null,
          failedLoginAttempts: 0,
          lockedUntil: null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id));

      await revokeAllUserSessions(user.id);
      await logAudit({
        actorId: user.id,
        actorEmail: user.email,
        action: 'auth.password_reset',
        resourceType: 'user',
        resourceId: user.id,
      });

      res.json({ ok: true, message: 'Password updated and all prior sessions revoked. Sign in now.' });
    } catch (err) {
      handleRouteError(res, err, 'Unable to reset password.');
    }
  });

  router.post('/auth/resend-verification', authResetLimiter, requireAuth, async (req: AuthRequest, res) => {
    try {
      const u = req.appUser!;
      if (u.emailVerified) {
        res.json({ ok: true, message: 'Email address is already verified.' });
        return;
      }
      const verifyToken = createOpaqueToken().raw.slice(0, 24);
      await db
        .update(users)
        .set({
          verificationToken: hashToken(verifyToken),
          verificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          updatedAt: new Date(),
        })
        .where(eq(users.id, u.id));
      res.json({
        ok: true,
        message: allowPreviewAuthTokens
          ? 'New verification code generated for this preview environment.'
          : 'Verification email queued.',
        ...(allowPreviewAuthTokens ? { verificationPreviewToken: verifyToken } : {}),
      });
    } catch (err) {
      handleRouteError(res, err, 'Unable to generate verification code.');
    }
  });

  router.post('/auth/verify-email', authResetLimiter, requireOriginForAuthCookie, async (req, res) => {
    const schema = z.object({ token: z.string().trim().min(6) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Verification code is required.' });
      return;
    }

    try {
      const rows = await db
        .select()
        .from(users)
        .where(eq(users.verificationToken, hashToken(parsed.data.token)))
        .limit(1);
      const user = rows[0];
      if (!user) {
        res.status(400).json({ error: 'Invalid verification code.' });
        return;
      }
      if (user.verificationExpiresAt && user.verificationExpiresAt < new Date()) {
        res.status(400).json({ error: 'Verification code has expired. Request a new code.' });
        return;
      }
      await db
        .update(users)
        .set({
          emailVerified: true,
          verificationToken: null,
          verificationExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id));
      await logAudit({
        actorId: user.id,
        actorEmail: user.email,
        action: 'auth.email_verified',
        resourceType: 'user',
        resourceId: user.id,
      });
      res.json({ ok: true, message: 'Email address verified.' });
    } catch (err) {
      handleRouteError(res, err, 'Unable to verify email.');
    }
  });

  router.get('/auth/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      let csrfToken: string | undefined;
      if (req.authSessionId) {
        csrfToken = await issueCsrfForExistingSession(req.authSessionId);
      }
      res.json({ user: req.appUser, ...(csrfToken ? { csrfToken } : {}) });
    } catch (err) {
      handleRouteError(res, err, 'Unable to load session profile.');
    }
  });

  router.patch('/auth/profile', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(80),
      title: z.string().trim().min(1).max(80),
      department: z.string().trim().min(1).max(80),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid profile details.' });
      return;
    }
    try {
      const [updated] = await db
        .update(users)
        .set({
          name: parsed.data.name,
          title: parsed.data.title,
          department: parsed.data.department,
          updatedAt: new Date(),
        })
        .where(eq(users.id, req.appUser!.id))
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
      await logAudit({
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'user.profile_update',
        resourceType: 'user',
        resourceId: req.appUser!.id,
      });
      res.json({ user: updated });
    } catch (err) {
      handleRouteError(res, err, 'Unable to update profile.');
    }
  });

  router.post('/auth/change-password', authStrictLimiter, requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      currentPassword: z.string().min(1).max(128),
      newPassword: z.string().min(8).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }
    const pwCheck = buildStrongPasswordCheck(parsed.data.newPassword);
    if (!pwCheck.valid) {
      res.status(400).json({ error: pwCheck.error });
      return;
    }
    try {
      const rows = await db.select().from(users).where(eq(users.id, req.appUser!.id)).limit(1);
      const user = rows[0];
      if (!user || user.authProvider !== 'password') {
        res.status(400).json({ error: 'Password changes apply only to email/password accounts.' });
        return;
      }
      const check = await verifyPassword(parsed.data.currentPassword, user.passwordHash);
      if (!check.valid) {
        await logAudit({
          actorId: user.id,
          actorEmail: user.email,
          action: 'auth.password_change_failed',
          resourceType: 'user',
          resourceId: user.id,
        });
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }
      const newHash = await hashPassword(parsed.data.newPassword);
      await db
        .update(users)
        .set({ passwordHash: newHash, updatedAt: new Date() })
        .where(eq(users.id, user.id));
      // Revoke all other active sessions after a password change
      await revokeAllUserSessions(user.id, req.authSessionId);
      await logAudit({
        actorId: user.id,
        actorEmail: user.email,
        action: 'auth.password_change',
        resourceType: 'user',
        resourceId: user.id,
      });
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Unable to change password.');
    }
  });

  // ---------------- Overview Dashboard ----------------
  router.get('/overview', requireAuth, async (req: AuthRequest, res) => {
    try {
      const u = req.appUser!;
      const accessibleIds = await getAccessibleMeetingIds(u);
      const userMeetings =
        accessibleIds.length > 0
          ? await db
              .select()
              .from(meetings)
              .where(inArray(meetings.id, accessibleIds))
              .orderBy(desc(meetings.createdAt))
          : [];

      const meetingIds = userMeetings.map((m) => m.id);
      const notes =
        meetingIds.length > 0
          ? await db
              .select({
                id: aiMeetingNotes.id,
                meetingId: aiMeetingNotes.meetingId,
                executiveSummary: aiMeetingNotes.executiveSummary,
                status: aiMeetingNotes.status,
                updatedAt: aiMeetingNotes.updatedAt,
                meetingTitle: meetings.title,
                meetingCode: meetings.code,
                uncertainFlags: aiMeetingNotes.uncertainFlags,
              })
              .from(aiMeetingNotes)
              .innerJoin(meetings, eq(aiMeetingNotes.meetingId, meetings.id))
              .where(inArray(aiMeetingNotes.meetingId, meetingIds))
              .orderBy(desc(aiMeetingNotes.updatedAt))
              .limit(6)
          : [];

      const isDemoUser = u.authProvider === 'demo';
      const fileConditions = [
        eq(sharedFiles.ownerId, u.id),
        and(
          eq(sharedFiles.visibility, 'team'),
          isDemoUser ? eq(users.authProvider, 'demo') : ne(users.authProvider, 'demo'),
        ),
      ];
      if (meetingIds.length > 0) {
        fileConditions.push(and(eq(sharedFiles.visibility, 'meeting'), inArray(sharedFiles.meetingId, meetingIds)));
      }
      const files = await db
        .select({
          id: sharedFiles.id,
          meetingId: sharedFiles.meetingId,
          ownerId: sharedFiles.ownerId,
          originalName: sharedFiles.originalName,
          storedName: sharedFiles.storedName,
          mimeType: sharedFiles.mimeType,
          sizeBytes: sharedFiles.sizeBytes,
          visibility: sharedFiles.visibility,
          storageBackend: sharedFiles.storageBackend,
          createdAt: sharedFiles.createdAt,
        })
        .from(sharedFiles)
        .innerJoin(users, eq(sharedFiles.ownerId, users.id))
        .where(u.role === 'admin' ? undefined : or(...fileConditions))
        .orderBy(desc(sharedFiles.createdAt))
        .limit(6);

      const userNotifications = await db
        .select()
        .from(notifications)
        .where(eq(notifications.userId, u.id))
        .orderBy(desc(notifications.createdAt))
        .limit(8);

      const openActionsCount =
        meetingIds.length > 0
          ? await db
              .select({ count: sql<number>`count(*)::int` })
              .from(meetingActionItems)
              .where(
                and(
                  inArray(meetingActionItems.meetingId, meetingIds),
                  eq(meetingActionItems.status, 'open'),
                ),
              )
          : [{ count: 0 }];

      const boardFilter =
        meetingIds.length > 0
          ? or(eq(whiteboards.ownerId, u.id), inArray(whiteboards.meetingId, meetingIds))
          : eq(whiteboards.ownerId, u.id);
      const boardsCount = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(whiteboards)
        .where(boardFilter);

      res.json({
        stats: {
          upcomingCount: userMeetings.filter((m) => m.status === 'scheduled' || m.status === 'live').length,
          notesCount: notes.length,
          openActionItems: openActionsCount[0]?.count ?? 0,
          filesCount: files.length,
          whiteboardsCount: boardsCount[0]?.count ?? 0,
        },
        upcomingMeetings: userMeetings.filter((m) => m.status === 'scheduled' || m.status === 'live').slice(0, 6),
        recentMeetings: userMeetings.filter((m) => m.status === 'ended').slice(0, 6),
        recentNotes: notes,
        sharedFiles: files,
        notifications: userNotifications,
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load dashboard overview.');
    }
  });

  // ---------------- Meetings ----------------
  router.get('/meetings', requireAuth, async (req: AuthRequest, res) => {
    try {
      const u = req.appUser!;
      const { limit, offset } = buildPaginationParams(
        req.query['limit'] as string | undefined,
        req.query['offset'] as string | undefined,
        50,
        100,
      );
      const workspaceIdQuery = typeof req.query['workspaceId'] === 'string' ? req.query['workspaceId'] : undefined;
      if (workspaceIdQuery && isUuid(workspaceIdQuery)) {
        const wsCheck = await getWorkspaceMembership(u, workspaceIdQuery);
        if (!wsCheck.canAccess) {
          res.status(403).json({ error: 'Not authorized to access this workspace.' });
          return;
        }
      }

      const accessibleIds = await getAccessibleMeetingIds(u);
      const baseCondition =
        accessibleIds.length > 0 ? inArray(meetings.id, accessibleIds) : null;
      const whereClause =
        baseCondition && workspaceIdQuery && isUuid(workspaceIdQuery)
          ? and(baseCondition, eq(meetings.workspaceId, workspaceIdQuery))
          : baseCondition;

      const [totalRow, rows] = whereClause
        ? await Promise.all([
            db.select({ count: sql<number>`count(*)::int` }).from(meetings).where(whereClause),
            db
              .select()
              .from(meetings)
              .where(whereClause)
              .orderBy(desc(meetings.createdAt))
              .limit(limit)
              .offset(offset),
          ])
        : [[{ count: 0 }], []];

      const total = totalRow[0]?.count ?? 0;
      const meetingIds = rows.map((r) => r.id);
      const participants =
        meetingIds.length > 0
          ? await db
              .select()
              .from(meetingParticipants)
              .where(inArray(meetingParticipants.meetingId, meetingIds))
          : [];

      const countMap = new Map<string, number>();
      for (const p of participants) {
        countMap.set(p.meetingId, (countMap.get(p.meetingId) || 0) + 1);
      }

      res.json({
        meetings: rows.map((m) => ({
          ...m,
          participantCount: countMap.get(m.id) || 1,
        })),
        pagination: {
          limit,
          offset,
          total,
          hasMore: offset + rows.length < total,
        },
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load meetings.');
    }
  });

  router.post('/meetings', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      title: z.string().trim().min(2).max(120),
      description: z.string().trim().max(500).optional(),
      workspaceId: z.string().uuid().optional().nullable(),
      scheduledAt: z.string().optional().nullable(),
      durationMinutes: z.number().int().min(5).max(480).optional(),
      instant: z.boolean().optional(),
      transcriptionEnabled: z.boolean().optional(),
      waitingRoomEnabled: z.boolean().optional(),
      consentPolicy: z.enum(['host_or_all', 'all_active']).optional(),
      retentionDays: z.number().int().min(7).max(730).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid meeting details.' });
      return;
    }

    try {
      const u = req.appUser!;
      let resolvedWorkspaceId: string;
      let defaultRetention = 90;

      if (parsed.data.workspaceId) {
        const wsCheck = await getWorkspaceMembership(u, parsed.data.workspaceId);
        if (!wsCheck.workspace || !wsCheck.canAccess) {
          res.status(403).json({ error: 'Not authorized to create meetings in this workspace.' });
          return;
        }
        resolvedWorkspaceId = wsCheck.workspace.id;
        defaultRetention = wsCheck.workspace.transcriptRetentionDays;
      } else {
        const ws = await ensureUserWorkspace(u);
        resolvedWorkspaceId = ws.id;
        defaultRetention = ws.transcriptRetentionDays;
      }

      const code = generateMeetingCode();
      const isInstant = Boolean(parsed.data.instant);
      const retentionDays = parsed.data.retentionDays ?? defaultRetention;
      const purgeAfter = computeRetentionPurgeDate(retentionDays);

      const meeting = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(meetings)
          .values({
            code,
            workspaceId: resolvedWorkspaceId,
            title: parsed.data.title,
            description: parsed.data.description || '',
            hostId: u.id,
            scheduledAt: parsed.data.scheduledAt ? new Date(parsed.data.scheduledAt) : new Date(),
            durationMinutes: parsed.data.durationMinutes ?? 45,
            status: isInstant ? 'live' : 'scheduled',
            transcriptionEnabled: Boolean(parsed.data.transcriptionEnabled),
            waitingRoomEnabled: Boolean(parsed.data.waitingRoomEnabled),
            consentPolicy: parsed.data.consentPolicy ?? 'host_or_all',
            retentionDays,
            purgeAfter,
            startedAt: isInstant ? new Date() : null,
          })
          .returning();

        await tx.insert(meetingParticipants).values({
          meetingId: created.id,
          userId: u.id,
          displayName: u.name,
          email: u.email,
          role: 'host',
          status: isInstant ? 'joined' : 'invited',
          joinedAt: isInstant ? new Date() : null,
        });

        await tx.insert(meetingTranscripts).values({
          meetingId: created.id,
          status: created.transcriptionEnabled ? 'recording' : 'idle',
          retentionDays,
          purgeAfter,
          startedAt: created.transcriptionEnabled && isInstant ? new Date() : null,
        });

        return created;
      });

      await logAudit({
        workspaceId: resolvedWorkspaceId,
        actorId: u.id,
        actorEmail: u.email,
        action: 'meeting.create',
        resourceType: 'meeting',
        resourceId: meeting.id,
        metadata: { code: meeting.code, instant: isInstant },
      });

      if (isInstant && isLiveKitConfigured()) {
        ensureLiveKitRoom(meeting.code).catch((err) => {
          console.warn('LiveKit room pre-creation failed:', err);
        });
      }

      res.status(201).json({ meeting });
    } catch (err) {
      handleRouteError(res, err, 'Failed to create meeting.');
    }
  });

  router.get('/meetings/:codeOrId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const key = String(req.params['codeOrId']).trim();
      const access = await getMeetingAccess(req.appUser!, key);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.canAccess) {
        res.status(403).json({ error: 'Join this meeting using its code before viewing room contents.' });
        return;
      }
      const meeting = access.meeting;

      const [participants, consents, messages, files, boards] = await Promise.all([
        db.select().from(meetingParticipants).where(eq(meetingParticipants.meetingId, meeting.id)),
        db.select().from(transcriptionConsents).where(eq(transcriptionConsents.meetingId, meeting.id)),
        db
          .select()
          .from(chatMessages)
          .where(eq(chatMessages.meetingId, meeting.id))
          .orderBy(chatMessages.createdAt),
        db.select().from(sharedFiles).where(eq(sharedFiles.meetingId, meeting.id)),
        db.select().from(whiteboards).where(eq(whiteboards.meetingId, meeting.id)),
      ]);

      res.json({
        meeting,
        participants,
        consents,
        messages,
        files,
        whiteboards: boards,
        hostStatus: roomLifecycle?.getRoomMeta(meeting.code) ?? null,
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load meeting room.');
    }
  });

  // LiveKit SFU room creation & backend-only token issuance (sole multi-user media transport)
  router.post('/meetings/:code/livekit-token', requireAuth, async (req: AuthRequest, res) => {
    try {
      const u = req.appUser!;
      const code = normalizeMeetingCode(String(req.params['code'] || ''));
      const access = await getMeetingAccess(u, code);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.canAccess || !access.role) {
        res.status(403).json({ error: 'Join the meeting room before requesting a media token.' });
        return;
      }
      if (access.meeting.status === 'ended') {
        res.status(410).json({ error: 'This meeting has already ended.' });
        return;
      }

      if (!isLiveKitConfigured()) {
        res.status(503).json({
          error:
            'LiveKit SFU is not configured on this server. Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET to enable multi-user audio/video.',
          code: 'LIVEKIT_NOT_CONFIGURED',
        });
        return;
      }

      await ensureLiveKitRoom(access.meeting.code).catch((err) => {
        console.warn('LiveKit ensureRoom warning:', err);
      });

      const payload = await createLiveKitParticipantToken({
        roomCode: access.meeting.code,
        user: u,
        role: access.role,
      });

      res.json({
        ...payload,
        isHost: access.isHost,
      });
    } catch (err) {
      handleRouteError(res, err, 'Unable to issue LiveKit media token.');
    }
  });

  router.post('/meetings/:code/join', requireAuth, async (req: AuthRequest, res) => {
    try {
      const u = req.appUser!;
      const code = normalizeMeetingCode(String(req.params['code']));
      const rows = await db.select().from(meetings).where(eq(meetings.code, code)).limit(1);
      const meeting = rows[0];
      if (!meeting) {
        res.status(404).json({ error: `No meeting found for code "${code}".` });
        return;
      }

      if (meeting.status === 'ended' && meeting.hostId !== u.id && u.role !== 'admin') {
        res.status(410).json({ error: 'This meeting has already ended.' });
        return;
      }

      if (meeting.status === 'scheduled') {
        await db
          .update(meetings)
          .set({ status: 'live', startedAt: meeting.startedAt || new Date(), updatedAt: new Date() })
          .where(eq(meetings.id, meeting.id));
      }

      const existing = await db
        .select()
        .from(meetingParticipants)
        .where(and(eq(meetingParticipants.meetingId, meeting.id), eq(meetingParticipants.userId, u.id)))
        .limit(1);

      if (!existing[0]) {
        await db.insert(meetingParticipants).values({
          meetingId: meeting.id,
          userId: u.id,
          displayName: u.name,
          email: u.email,
          role: meeting.hostId === u.id ? 'host' : 'participant',
          status: 'joined',
          joinedAt: new Date(),
        });
      } else {
        await db
          .update(meetingParticipants)
          .set({ status: 'joined', joinedAt: new Date(), leftAt: null })
          .where(eq(meetingParticipants.id, existing[0].id));
      }

      if (isLiveKitConfigured()) {
        ensureLiveKitRoom(meeting.code).catch(() => {});
      }

      const refreshedAccess = await getMeetingAccess(u, meeting.id);
      res.json({
        meeting: { ...meeting, status: meeting.status === 'ended' ? 'ended' : 'live' },
        role: refreshedAccess.role ?? 'participant',
      });
    } catch (err) {
      handleRouteError(res, err, 'Unable to join meeting.');
    }
  });

  // Explicit host/co-host end meeting for everyone (distinct from disconnecting or leaving)
  router.post('/meetings/:id/end', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, id);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.canModerate) {
        res.status(403).json({ error: 'Only the host or a co-host can end this meeting for everyone.' });
        return;
      }

      const [updated] = await db
        .update(meetings)
        .set({ status: 'ended', endedAt: new Date(), updatedAt: new Date() })
        .where(eq(meetings.id, id))
        .returning();

      if (roomLifecycle) {
        await roomLifecycle.markExplicitEnd(access.meeting.code);
      } else {
        io.to(`room:${access.meeting.code}`).emit('meeting:updated', { status: 'ended' });
        io.to(`room:${access.meeting.code}`).emit('meeting:ended', {
          code: access.meeting.code,
          reason: 'host_ended',
        });
      }

      await logAudit({
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'meeting.end',
        resourceType: 'meeting',
        resourceId: id,
      });

      res.json({ meeting: updated });
    } catch (err) {
      handleRouteError(res, err, 'Failed to end meeting.');
    }
  });

  // Promote or demote participant to/from co-host (host/admin only; server-authoritative)
  router.patch('/meetings/:id/participants/:participantId/role', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({ role: z.enum(['cohost', 'participant']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Role must be cohost or participant.' });
      return;
    }

    try {
      const id = String(req.params['id']);
      const participantId = String(req.params['participantId']);
      if (!isUuid(id) || !isUuid(participantId)) {
        res.status(400).json({ error: 'Invalid meeting or participant ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, id);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.isHost) {
        res.status(403).json({ error: 'Only the meeting host can assign co-host permissions.' });
        return;
      }

      const pRows = await db
        .select()
        .from(meetingParticipants)
        .where(
          and(eq(meetingParticipants.id, participantId), eq(meetingParticipants.meetingId, id)),
        )
        .limit(1);
      const target = pRows[0];
      if (!target) {
        res.status(404).json({ error: 'Participant not found in this meeting.' });
        return;
      }
      if (target.userId === access.meeting.hostId) {
        res.status(400).json({ error: 'Cannot change the role of the meeting host.' });
        return;
      }

      const [updated] = await db
        .update(meetingParticipants)
        .set({ role: parsed.data.role })
        .where(eq(meetingParticipants.id, participantId))
        .returning();

      if (target.userId && roomLifecycle) {
        roomLifecycle.syncParticipantRole(access.meeting.code, target.userId, parsed.data.role);
      }

      await logAudit({
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'meeting.participant_role_update',
        resourceType: 'meeting_participant',
        resourceId: participantId,
        metadata: { meetingId: id, role: parsed.data.role },
      });

      res.json({ participant: updated });
    } catch (err) {
      handleRouteError(res, err, 'Failed to update participant role.');
    }
  });

  router.patch('/meetings/:id', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      title: z.string().trim().min(2).max(120).optional(),
      status: z.enum(['scheduled', 'live', 'ended']).optional(),
      transcriptionEnabled: z.boolean().optional(),
      waitingRoomEnabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid meeting update.' });
      return;
    }

    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, id);
      const existing = access.meeting;
      if (!existing) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      const isControlOnlyUpdate =
        parsed.data.title === undefined &&
        (parsed.data.status === undefined || parsed.data.status === 'live');
      if (!access.isHost && !(access.canModerate && isControlOnlyUpdate)) {
        res.status(403).json({ error: 'Only the host or co-host can update meeting controls.' });
        return;
      }

      const [updated] = await db
        .update(meetings)
        .set({
          title: parsed.data.title ?? existing.title,
          status: parsed.data.status ?? existing.status,
          transcriptionEnabled: parsed.data.transcriptionEnabled ?? existing.transcriptionEnabled,
          waitingRoomEnabled: parsed.data.waitingRoomEnabled ?? existing.waitingRoomEnabled,
          startedAt: parsed.data.status === 'live' ? existing.startedAt || new Date() : existing.startedAt,
          endedAt: parsed.data.status === 'ended' ? new Date() : existing.endedAt,
          updatedAt: new Date(),
        })
        .where(eq(meetings.id, id))
        .returning();

      io.to(`room:${existing.code}`).emit('meeting:updated', {
        status: updated.status,
        transcriptionEnabled: updated.transcriptionEnabled,
        waitingRoomEnabled: updated.waitingRoomEnabled,
      });

      res.json({ meeting: updated });
    } catch (err) {
      handleRouteError(res, err, 'Failed to update meeting.');
    }
  });

  router.delete('/meetings/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const existingRows = await db.select().from(meetings).where(eq(meetings.id, id)).limit(1);
      const existing = existingRows[0];
      if (!existing) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (existing.hostId !== req.appUser!.id && req.appUser!.role !== 'admin') {
        res.status(403).json({ error: 'Only the host or an administrator can delete this meeting.' });
        return;
      }
      await db.delete(meetings).where(eq(meetings.id, id));
      await logAudit({
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'meeting.delete',
        resourceType: 'meeting',
        resourceId: id,
      });
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Failed to delete meeting.');
    }
  });

  router.post('/meetings/:id/invite', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({ email: z.string().trim().email() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid email address.' });
      return;
    }

    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, id);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.isHost) {
        res.status(403).json({ error: 'Only the host can invite participants.' });
        return;
      }
      const token = createOpaqueToken().raw.slice(0, 20);
      const [invite] = await db
        .insert(meetingInvitations)
        .values({
          meetingId: access.meeting.id,
          email: parsed.data.email.toLowerCase(),
          invitedBy: req.appUser!.id,
          token,
          status: 'pending',
        })
        .returning();
      res.status(201).json({ invitation: invite });
    } catch (err) {
      handleRouteError(res, err, 'Unable to send invitation.');
    }
  });

  router.post('/meetings/:id/consent', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      consented: z.boolean(),
      reason: z.string().trim().max(240).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Consent boolean required.' });
      return;
    }

    try {
      const meetingId = String(req.params['id']);
      if (!isUuid(meetingId)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const u = req.appUser!;
      const access = await getMeetingAccess(u, meetingId);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.canAccess) {
        res.status(403).json({ error: 'Join this meeting before recording consent.' });
        return;
      }

      const existing = await db
        .select()
        .from(transcriptionConsents)
        .where(and(eq(transcriptionConsents.meetingId, meetingId), eq(transcriptionConsents.userId, u.id)))
        .limit(1);

      let consent;
      if (existing[0]) {
        const [updated] = await db
          .update(transcriptionConsents)
          .set({ consented: parsed.data.consented, updatedAt: new Date() })
          .where(eq(transcriptionConsents.id, existing[0].id))
          .returning();
        consent = updated;
      } else {
        const [inserted] = await db
          .insert(transcriptionConsents)
          .values({
            meetingId,
            userId: u.id,
            participantName: u.name,
            consented: parsed.data.consented,
          })
          .returning();
        consent = inserted;
      }

      await recordConsentEvent({
        meetingId,
        userId: u.id,
        participantName: u.name,
        action: parsed.data.consented ? 'granted' : 'withdrawn',
        reason: parsed.data.reason,
      });

      let cancelledJobs = 0;
      if (!parsed.data.consented) {
        cancelledJobs = await cancelPendingMeetingAiJobs(
          meetingId,
          `Cancelled because ${u.name} withdrew transcription consent.`,
          io,
          access.meeting.code,
        );
        if (access.meeting.consentPolicy === 'all_active' || access.isHost) {
          await db
            .update(meetings)
            .set({ transcriptionEnabled: false, updatedAt: new Date() })
            .where(eq(meetings.id, meetingId));
        }
      }

      const consentStatus = await checkMeetingConsentGate(meetingId);
      io.to(`room:${access.meeting.code}`).emit('consent:updated', { consent, consentStatus });

      await logAudit({
        workspaceId: access.meeting.workspaceId,
        actorId: u.id,
        actorEmail: u.email,
        action: parsed.data.consented ? 'consent.grant' : 'consent.withdraw',
        resourceType: 'meeting',
        resourceId: meetingId,
        metadata: { cancelledJobs },
      });

      res.json({ consent, consentStatus, cancelledJobs });
    } catch (err) {
      handleRouteError(res, err, 'Failed to save transcription consent.');
    }
  });

  router.patch('/meetings/:id/transcription-policy', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      transcriptionEnabled: z.boolean().optional(),
      consentPolicy: z.enum(['host_or_all', 'all_active']).optional(),
      retentionDays: z.number().int().min(7).max(730).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid transcription policy settings.' });
      return;
    }

    try {
      const meetingId = String(req.params['id']);
      if (!isUuid(meetingId)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const u = req.appUser!;
      const access = await getMeetingAccess(u, meetingId);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.canModerate) {
        res.status(403).json({ error: 'Only the host or co-host can change transcription policy.' });
        return;
      }

      const patch: Partial<typeof meetings.$inferInsert> = { updatedAt: new Date() };
      if (parsed.data.transcriptionEnabled !== undefined) {
        patch.transcriptionEnabled = parsed.data.transcriptionEnabled;
      }
      if (parsed.data.consentPolicy) {
        patch.consentPolicy = parsed.data.consentPolicy;
      }
      if (parsed.data.retentionDays !== undefined) {
        patch.retentionDays = parsed.data.retentionDays;
        patch.purgeAfter = computeRetentionPurgeDate(parsed.data.retentionDays);
      }

      const [updatedMeeting] = await db
        .update(meetings)
        .set(patch)
        .where(eq(meetings.id, meetingId))
        .returning();

      if (parsed.data.retentionDays !== undefined) {
        await db
          .update(meetingTranscripts)
          .set({
            retentionDays: parsed.data.retentionDays,
            purgeAfter: computeRetentionPurgeDate(parsed.data.retentionDays),
            updatedAt: new Date(),
          })
          .where(eq(meetingTranscripts.meetingId, meetingId));
        await recordConsentEvent({
          meetingId,
          userId: u.id,
          participantName: u.name,
          action: 'retention_updated',
          reason: `Retention set to ${parsed.data.retentionDays} days`,
        });
      }

      if (parsed.data.transcriptionEnabled === true) {
        await recordConsentEvent({
          meetingId,
          userId: u.id,
          participantName: u.name,
          action: 'transcription_started',
        });
      } else if (parsed.data.transcriptionEnabled === false) {
        await recordConsentEvent({
          meetingId,
          userId: u.id,
          participantName: u.name,
          action: 'transcription_stopped',
        });
        await cancelPendingMeetingAiJobs(
          meetingId,
          'Transcription stopped by host.',
          io,
          access.meeting.code,
        );
      }

      const consentStatus = await checkMeetingConsentGate(meetingId);
      io.to(`room:${access.meeting.code}`).emit('consent:updated', { consentStatus });

      res.json({ meeting: updatedMeeting, consentStatus });
    } catch (err) {
      handleRouteError(res, err, 'Failed to update transcription policy.');
    }
  });

  router.get('/meetings/:id/chat', requireAuth, async (req: AuthRequest, res) => {
    try {
      const meetingId = String(req.params['id']);
      if (!isUuid(meetingId)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, meetingId);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.canAccess) {
        res.status(403).json({ error: 'Not authorized to view this meeting chat.' });
        return;
      }
      const rows = await db
        .select()
        .from(chatMessages)
        .where(eq(chatMessages.meetingId, meetingId))
        .orderBy(chatMessages.createdAt);
      res.json({ messages: rows });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load meeting chat.');
    }
  });

  router.post('/meetings/:id/chat', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({ body: z.string().trim().min(1).max(2000) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Message cannot be empty.' });
      return;
    }

    try {
      const meetingId = String(req.params['id']);
      if (!isUuid(meetingId)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const u = req.appUser!;
      const access = await getMeetingAccess(u, meetingId);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.canAccess) {
        res.status(403).json({ error: 'Not authorized to send messages in this meeting.' });
        return;
      }

      const [msg] = await db
        .insert(chatMessages)
        .values({
          meetingId,
          senderId: u.id,
          senderName: u.name,
          body: parsed.data.body,
          kind: 'text',
        })
        .returning();

      io.to(`room:${access.meeting.code}`).emit('chat:message', msg);

      res.status(201).json({ message: msg });
    } catch (err) {
      handleRouteError(res, err, 'Failed to send message.');
    }
  });

  // ---------------- AI Meeting Assistant & Notes ----------------
  router.get('/notes', requireAuth, async (req: AuthRequest, res) => {
    try {
      const u = req.appUser!;
      const { limit, offset } = buildPaginationParams(
        req.query['limit'] as string | undefined,
        req.query['offset'] as string | undefined,
        50,
        100,
      );
      const [accessibleMeetingIds, sharedNotes] = await Promise.all([
        getAccessibleMeetingIds(u),
        db
          .select({ noteId: noteShares.noteId })
          .from(noteShares)
          .where(
            or(
              eq(noteShares.sharedWithUserId, u.id),
              eq(noteShares.sharedWithEmail, u.email.toLowerCase()),
            ),
          ),
      ]);
      const sharedNoteIds = sharedNotes.map((s) => s.noteId);
      if (accessibleMeetingIds.length === 0 && sharedNoteIds.length === 0) {
        res.json({ notes: [], pagination: { limit, offset, total: 0, hasMore: false } });
        return;
      }
      const noteConditions = [];
      if (accessibleMeetingIds.length > 0) {
        noteConditions.push(inArray(aiMeetingNotes.meetingId, accessibleMeetingIds));
      }
      if (sharedNoteIds.length > 0) {
        noteConditions.push(inArray(aiMeetingNotes.id, sharedNoteIds));
      }
      const whereClause = or(...noteConditions);

      const [totalRows, rows] = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` }).from(aiMeetingNotes).where(whereClause),
        db
          .select({
            id: aiMeetingNotes.id,
            meetingId: aiMeetingNotes.meetingId,
            executiveSummary: aiMeetingNotes.executiveSummary,
            decisions: aiMeetingNotes.decisions,
            uncertainFlags: aiMeetingNotes.uncertainFlags,
            status: aiMeetingNotes.status,
            currentVersion: aiMeetingNotes.currentVersion,
            modelUsed: aiMeetingNotes.modelUsed,
            generatedAt: aiMeetingNotes.generatedAt,
            approvedAt: aiMeetingNotes.approvedAt,
            meetingTitle: meetings.title,
            meetingCode: meetings.code,
            durationMinutes: meetings.durationMinutes,
            scheduledAt: meetings.scheduledAt,
          })
          .from(aiMeetingNotes)
          .innerJoin(meetings, eq(aiMeetingNotes.meetingId, meetings.id))
          .where(whereClause)
          .orderBy(desc(aiMeetingNotes.updatedAt))
          .limit(limit)
          .offset(offset),
      ]);

      const total = totalRows[0]?.count ?? 0;
      const noteIds = rows.map((r) => r.id);
      const actions =
        noteIds.length > 0
          ? await db
              .select()
              .from(meetingActionItems)
              .where(inArray(meetingActionItems.noteId, noteIds))
          : [];

      const actionCountMap = new Map<string, number>();
      for (const a of actions) {
        actionCountMap.set(a.noteId, (actionCountMap.get(a.noteId) || 0) + 1);
      }

      res.json({
        notes: rows.map((r) => ({
          ...r,
          actionItemCount: actionCountMap.get(r.id) || 0,
        })),
        pagination: {
          limit,
          offset,
          total,
          hasMore: offset + rows.length < total,
        },
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load AI meeting notes.');
    }
  });

  router.get('/meetings/:id/ai-workspace', requireAuth, async (req: AuthRequest, res) => {
    try {
      const meetingId = String(req.params['id']);
      if (!isUuid(meetingId)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, meetingId);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.canAccess) {
        const existingNote = await db
          .select({ id: aiMeetingNotes.id })
          .from(aiMeetingNotes)
          .where(eq(aiMeetingNotes.meetingId, meetingId))
          .limit(1);
        const shared =
          existingNote[0]
            ? await db
                .select({ id: noteShares.id })
                .from(noteShares)
                .where(
                  and(
                    eq(noteShares.noteId, existingNote[0].id),
                    or(
                      eq(noteShares.sharedWithUserId, req.appUser!.id),
                      eq(noteShares.sharedWithEmail, req.appUser!.email.toLowerCase()),
                    ),
                  ),
                )
                .limit(1)
            : [];
        if (shared.length === 0) {
          res.status(403).json({ error: 'Not authorized to access this meeting workspace.' });
          return;
        }
      }
      const meeting = access.meeting;
      const transcript = await ensureTranscriptRecord(meetingId, meeting.retentionDays || 90);
      const { limit, offset } = buildPaginationParams(
        req.query['segLimit'] as string | undefined,
        req.query['segOffset'] as string | undefined,
        200,
        500,
      );

      const [
        speakers,
        segmentsCountRow,
        segments,
        noteRows,
        participants,
        consents,
        events,
        jobs,
        consentStatus,
      ] = await Promise.all([
        db.select().from(transcriptSpeakers).where(eq(transcriptSpeakers.transcriptId, transcript.id)),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(transcriptSegments)
          .where(eq(transcriptSegments.transcriptId, transcript.id)),
        db
          .select()
          .from(transcriptSegments)
          .where(eq(transcriptSegments.transcriptId, transcript.id))
          .orderBy(asc(transcriptSegments.timestampMs), asc(transcriptSegments.createdAt))
          .limit(limit)
          .offset(offset),
        db.select().from(aiMeetingNotes).where(eq(aiMeetingNotes.meetingId, meetingId)).limit(1),
        db.select().from(meetingParticipants).where(eq(meetingParticipants.meetingId, meetingId)),
        db.select().from(transcriptionConsents).where(eq(transcriptionConsents.meetingId, meetingId)),
        db
          .select()
          .from(consentEvents)
          .where(eq(consentEvents.meetingId, meetingId))
          .orderBy(desc(consentEvents.createdAt))
          .limit(50),
        db
          .select()
          .from(aiJobs)
          .where(eq(aiJobs.meetingId, meetingId))
          .orderBy(desc(aiJobs.createdAt))
          .limit(30),
        checkMeetingConsentGate(meetingId),
      ]);

      const note = noteRows[0] ?? null;
      const [actionItems, shares, noteVersions] = note
        ? await Promise.all([
            db
              .select()
              .from(meetingActionItems)
              .where(eq(meetingActionItems.noteId, note.id))
              .orderBy(asc(meetingActionItems.createdAt)),
            db.select().from(noteShares).where(eq(noteShares.noteId, note.id)),
            db
              .select()
              .from(aiNoteVersions)
              .where(eq(aiNoteVersions.noteId, note.id))
              .orderBy(desc(aiNoteVersions.versionNumber))
              .limit(20),
          ])
        : [[], [], []];

      const totalSegments = segmentsCountRow[0]?.count ?? segments.length;

      res.json({
        meeting,
        transcript,
        speakers,
        segments,
        segmentsPagination: {
          limit,
          offset,
          total: totalSegments,
          hasMore: offset + segments.length < totalSegments,
        },
        note,
        noteVersions,
        actionItems,
        shares,
        participants,
        consents,
        consentEvents: events,
        consentStatus,
        jobs: jobs.map(formatJobPublic),
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load AI notes workspace.');
    }
  });

  router.get('/meetings/:id/ai-jobs', requireAuth, async (req: AuthRequest, res) => {
    try {
      const meetingId = String(req.params['id']);
      if (!isUuid(meetingId)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, meetingId);
      if (!access.meeting || !access.canAccess) {
        res.status(access.meeting ? 403 : 404).json({ error: 'Not authorized to view AI jobs.' });
        return;
      }
      const jobs = await db
        .select()
        .from(aiJobs)
        .where(eq(aiJobs.meetingId, meetingId))
        .orderBy(desc(aiJobs.createdAt))
        .limit(30);
      res.json({ jobs: jobs.map(formatJobPublic) });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load AI jobs.');
    }
  });

  router.post('/meetings/:id/ai-jobs/:jobId/retry', requireAuth, async (req: AuthRequest, res) => {
    try {
      const meetingId = String(req.params['id']);
      const jobId = String(req.params['jobId']);
      if (!isUuid(meetingId) || !isUuid(jobId)) {
        res.status(400).json({ error: 'Invalid meeting or job ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, meetingId);
      if (!access.meeting || !access.isHost) {
        res.status(access.meeting ? 403 : 404).json({ error: 'Only the host can retry AI jobs.' });
        return;
      }
      const [job] = await db
        .select()
        .from(aiJobs)
        .where(and(eq(aiJobs.id, jobId), eq(aiJobs.meetingId, meetingId)))
        .limit(1);
      if (!job) {
        res.status(404).json({ error: 'Job not found.' });
        return;
      }
      if (job.jobType !== 'generate_notes') {
        res.status(400).json({ error: 'Only note generation jobs can be retried without re-uploading audio.' });
        return;
      }

      await db
        .update(aiJobs)
        .set({ status: 'queued', errorMessage: null, lockedBy: null, lockedAt: null, updatedAt: new Date() })
        .where(eq(aiJobs.id, job.id));

      const result = await executeGenerateNotesJob({
        jobId: job.id,
        io,
        roomCode: access.meeting.code,
      });

      res.json({
        note: result.note,
        actionItems: result.actionItems,
        modelUsed: result.modelUsed,
        chunkCount: result.chunkCount,
        hostDelivery: result.hostDelivery,
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to retry AI job.');
    }
  });

  router.post('/meetings/:id/transcript/segments', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      rawText: z.string().trim().min(1).max(30000).optional(),
      speakerLabel: z.string().trim().max(80).optional(),
      text: z.string().trim().min(1).max(4000).optional(),
      timestampMs: z.number().int().min(0).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || (!parsed.data.rawText && !parsed.data.text)) {
      res.status(400).json({ error: 'Transcript content is required.' });
      return;
    }

    try {
      const meetingId = String(req.params['id']);
      if (!isUuid(meetingId)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, meetingId);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.canAccess) {
        res.status(403).json({ error: 'Not authorized to modify this meeting transcript.' });
        return;
      }

      const transcript = await ensureTranscriptRecord(meetingId, access.meeting.retentionDays || 90);
      const entries = parsed.data.rawText
        ? (await import('../utils/aiPolicy.ts')).parseDiarizedTranscript(parsed.data.rawText, 0)
        : [
            {
              speakerLabel: parsed.data.speakerLabel || req.appUser!.name,
              timestampMs: parsed.data.timestampMs ?? 0,
              text: parsed.data.text!,
              overlapWarning: false,
              confidence: 'inferred' as const,
            },
          ];

      const { speakers, segments: inserted } = await upsertSpeakerAndPersistSegments({
        transcriptId: transcript.id,
        segments: entries,
      });

      await db
        .update(meetingTranscripts)
        .set({ status: 'ready', updatedAt: new Date() })
        .where(eq(meetingTranscripts.id, transcript.id));

      io.to(`room:${access.meeting.code}`).emit('transcript:segments', { segments: inserted, speakers });
      res.status(201).json({ segments: inserted, speakers });
    } catch (err) {
      handleRouteError(res, err, 'Failed to save transcript segments.');
    }
  });

  router.patch('/meetings/:id/transcript/segments/:segId', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      speakerLabel: z.string().trim().min(1).max(80).optional(),
      text: z.string().trim().min(1).max(4000).optional(),
      confidence: z.enum(['verified', 'inferred', 'unassigned']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid transcript edit.' });
      return;
    }

    try {
      const meetingId = String(req.params['id']);
      const segId = String(req.params['segId']);
      if (!isUuid(meetingId) || !isUuid(segId)) {
        res.status(400).json({ error: 'Invalid meeting or segment ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, meetingId);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.isHost) {
        res.status(403).json({ error: 'Only the host can edit transcript segments.' });
        return;
      }
      const tRows = await db
        .select({ id: meetingTranscripts.id })
        .from(meetingTranscripts)
        .where(eq(meetingTranscripts.meetingId, meetingId))
        .limit(1);
      if (!tRows[0]) {
        res.status(404).json({ error: 'Transcript not found.' });
        return;
      }
      const [updated] = await db
        .update(transcriptSegments)
        .set({
          ...(parsed.data.speakerLabel ? { speakerLabel: parsed.data.speakerLabel } : {}),
          ...(parsed.data.text ? { text: parsed.data.text } : {}),
          ...(parsed.data.confidence ? { confidence: parsed.data.confidence } : {}),
          edited: true,
        })
        .where(and(eq(transcriptSegments.id, segId), eq(transcriptSegments.transcriptId, tRows[0].id)))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Segment not found in this meeting.' });
        return;
      }
      res.json({ segment: updated });
    } catch (err) {
      handleRouteError(res, err, 'Failed to update transcript segment.');
    }
  });

  router.patch('/meetings/:id/transcript/speakers/:speakerId', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      displayName: z.string().trim().min(1).max(80),
      userId: z.string().uuid().optional().nullable(),
      confidence: z.enum(['verified', 'inferred', 'unassigned']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid speaker update.' });
      return;
    }

    try {
      const meetingId = String(req.params['id']);
      const speakerId = String(req.params['speakerId']);
      if (!isUuid(meetingId) || !isUuid(speakerId)) {
        res.status(400).json({ error: 'Invalid meeting or speaker ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, meetingId);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.isHost) {
        res.status(403).json({ error: 'Only the host can update speaker attribution.' });
        return;
      }
      const tRows = await db
        .select({ id: meetingTranscripts.id })
        .from(meetingTranscripts)
        .where(eq(meetingTranscripts.meetingId, meetingId))
        .limit(1);
      if (!tRows[0]) {
        res.status(404).json({ error: 'Transcript not found.' });
        return;
      }
      const rows = await db
        .select()
        .from(transcriptSpeakers)
        .where(and(eq(transcriptSpeakers.id, speakerId), eq(transcriptSpeakers.transcriptId, tRows[0].id)))
        .limit(1);
      const spk = rows[0];
      if (!spk) {
        res.status(404).json({ error: 'Speaker not found in this meeting.' });
        return;
      }

      const nextConfidence = parsed.data.confidence ?? 'verified';
      const updated = await db.transaction(async (tx) => {
        const [uSpk] = await tx
          .update(transcriptSpeakers)
          .set({
            displayName: parsed.data.displayName,
            ...(parsed.data.userId !== undefined ? { userId: parsed.data.userId } : {}),
            confidence: nextConfidence,
          })
          .where(eq(transcriptSpeakers.id, speakerId))
          .returning();

        await tx
          .update(transcriptSegments)
          .set({
            speakerId: speakerId,
            speakerLabel: parsed.data.displayName,
            confidence: nextConfidence,
            edited: true,
          })
          .where(
            and(
              eq(transcriptSegments.transcriptId, spk.transcriptId),
              or(
                eq(transcriptSegments.speakerId, speakerId),
                eq(transcriptSegments.speakerLabel, spk.displayName),
              ),
            ),
          );
        return uSpk;
      });

      res.json({ speaker: updated });
    } catch (err) {
      handleRouteError(res, err, 'Failed to update speaker attribution.');
    }
  });

  // Consent-gated audio transcription (full file upload) via Gemini 3.5 Transcribe
  const handleAudioTranscribe = async (req: AuthRequest, res: Response, isChunk: boolean) => {
    const meetingId = String(req.params['id']);
    try {
      if (!process.env['GEMINI_API_KEY']) {
        res.status(503).json({ error: 'AI transcription service is not configured on this server.' });
        return;
      }
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Attach an audio clip (MP3, WAV, WebM, OGG, or M4A) to transcribe.' });
        return;
      }
      if (!isUuid(meetingId)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, meetingId);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.canModerate) {
        res.status(403).json({ error: 'Only the host or co-host can transcribe meeting audio.' });
        return;
      }
      if (!isAllowedAudioFile(file)) {
        res.status(400).json({ error: 'Unsupported audio format. Upload MP3, WAV, WebM, OGG, or M4A audio.' });
        return;
      }

      // STRICT CONSENT GATE: refuse audio processing unless required consent is satisfied
      const consentGate = await checkMeetingConsentGate(meetingId);
      if (!consentGate.allowed) {
        res.status(403).json({
          error: consentGate.reason || 'Participant transcription consent is required before processing audio.',
          code: 'CONSENT_REQUIRED',
          consentStatus: consentGate,
        });
        return;
      }

      const offsetMs = Math.max(0, Number(req.body?.offsetMs || 0) || 0);
      const chunkIndex = Number(req.body?.chunkIndex || 0) || 0;
      const isPartial = String(req.body?.isPartial || 'false') === 'true';
      const idempotencyKey =
        typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey.trim()
          ? req.body.idempotencyKey.trim().slice(0, 120)
          : undefined;

      const { job, deduplicated } = await enqueueAiJob({
        workspaceId: access.meeting.workspaceId,
        meetingId,
        jobType: isChunk ? 'transcribe_chunk' : 'transcribe_audio',
        idempotencyKey,
        payloadJson: { mimeType: file.mimetype, bytes: file.size, offsetMs, chunkIndex },
        createdBy: req.appUser!.id,
      });

      if (deduplicated && job.status === 'completed') {
        res.json({
          deduplicated: true,
          silent: Boolean((job.resultJson as { silent?: boolean } | null)?.silent),
          job: formatJobPublic(job),
          segments: [],
        });
        return;
      }

      await db
        .update(aiJobs)
        .set({ status: 'running', attempts: sql`${aiJobs.attempts} + 1`, startedAt: new Date(), updatedAt: new Date() })
        .where(eq(aiJobs.id, job.id));

      const mimeType = (file.mimetype || 'audio/webm').split(';')[0].trim();
      const result = await runAudioTranscriptionWithGemini({
        audioBuffer: file.buffer,
        mimeType,
        offsetMs,
      });

      // Re-check consent before saving (handles withdrawal during in-flight transcription)
      const postCheck = await checkMeetingConsentGate(meetingId);
      if (!postCheck.allowed) {
        await db
          .update(aiJobs)
          .set({
            status: 'cancelled',
            errorMessage: 'Consent withdrawn while audio was processing.',
            completedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(aiJobs.id, job.id));
        res.status(403).json({
          error: 'Consent was withdrawn during processing; transcript was discarded.',
          code: 'CONSENT_WITHDRAWN',
        });
        return;
      }

      if (result.silent) {
        const [doneJob] = await db
          .update(aiJobs)
          .set({
            status: 'completed',
            resultJson: { silent: true, segmentCount: 0 },
            completedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(aiJobs.id, job.id))
          .returning();
        res.json({
          silent: true,
          transcriptText: '',
          segments: [],
          speakers: [],
          job: formatJobPublic(doneJob),
          message: 'No speech detected in this audio clip.',
        });
        return;
      }

      const transcript = await ensureTranscriptRecord(meetingId, access.meeting.retentionDays || 90);
      const { speakers, segments: saved } = await upsertSpeakerAndPersistSegments({
        transcriptId: transcript.id,
        segments: result.segments.map((s) => ({
          ...s,
          isPartial,
          sourceChunkId: isChunk ? `chunk-${chunkIndex}` : job.id,
        })),
      });

      await db
        .update(meetingTranscripts)
        .set({
          status: isChunk ? 'recording' : 'ready',
          chunkCount: sql`${meetingTranscripts.chunkCount} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(meetingTranscripts.id, transcript.id));

      const [doneJob] = await db
        .update(aiJobs)
        .set({
          status: 'completed',
          resultJson: { silent: false, segmentCount: saved.length },
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(aiJobs.id, job.id))
        .returning();

      io.to(`room:${access.meeting.code}`).emit(
        isPartial ? 'transcript:partial' : 'transcript:segments',
        { segments: saved, speakers, chunkIndex },
      );
      io.to(`room:${access.meeting.code}`).emit('ai:job-updated', formatJobPublic(doneJob));

      res.json({
        silent: false,
        transcriptText: result.rawText,
        segments: saved,
        speakers,
        job: formatJobPublic(doneJob),
      });
    } catch (err) {
      logEvent('error', 'ai.transcribe_failed', { meetingId, error: err instanceof Error ? err.message : 'err' });
      res.status(502).json({ error: 'Unable to transcribe audio with Gemini right now. Please try again.' });
    }
  };

  router.post(
    '/meetings/:id/transcribe-audio',
    requireAuth,
    audioUpload.single('audio'),
    async (req: AuthRequest, res) => {
      await handleAudioTranscribe(req, res, false);
    },
  );

  router.post(
    '/meetings/:id/transcribe-chunk',
    requireAuth,
    audioUpload.single('audio'),
    async (req: AuthRequest, res) => {
      await handleAudioTranscribe(req, res, true);
    },
  );

  // Structured AI meeting notes generation via durable ai_jobs queue
  router.post('/meetings/:id/generate-notes', requireAuth, async (req: AuthRequest, res) => {
    const bodySchema = z
      .object({
        idempotencyKey: z.string().trim().min(4).max(120).optional(),
      })
      .optional();
    const bodyParsed = bodySchema.safeParse(req.body);

    try {
      if (!process.env['GEMINI_API_KEY']) {
        res.status(503).json({ error: 'AI summarization service is not configured on this server.' });
        return;
      }
      const meetingId = String(req.params['id']);
      if (!isUuid(meetingId)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, meetingId);
      if (!access.meeting) {
        res.status(404).json({ error: 'Meeting not found.' });
        return;
      }
      if (!access.isHost) {
        res.status(403).json({ error: 'Only the host can generate AI meeting notes.' });
        return;
      }

      const idempotencyKey =
        bodyParsed.success && bodyParsed.data?.idempotencyKey
          ? bodyParsed.data.idempotencyKey
          : computeIdempotencyKey(['generate_notes', meetingId, Math.floor(Date.now() / 5000)]);

      const { job, deduplicated } = await enqueueAiJob({
        workspaceId: access.meeting.workspaceId,
        meetingId,
        jobType: 'generate_notes',
        idempotencyKey,
        createdBy: req.appUser!.id,
      });

      if (deduplicated && job.status === 'completed') {
        const [existingNote] = await db
          .select()
          .from(aiMeetingNotes)
          .where(eq(aiMeetingNotes.meetingId, meetingId))
          .limit(1);
        const existingActions = existingNote
          ? await db
              .select()
              .from(meetingActionItems)
              .where(eq(meetingActionItems.noteId, existingNote.id))
              .orderBy(asc(meetingActionItems.createdAt))
          : [];
        res.json({
          deduplicated: true,
          note: existingNote ?? null,
          actionItems: existingActions,
          job: formatJobPublic(job),
        });
        return;
      }

      const result = await executeGenerateNotesJob({
        jobId: job.id,
        io,
        roomCode: access.meeting.code,
      });

      const [updatedJob] = await db.select().from(aiJobs).where(eq(aiJobs.id, job.id)).limit(1);

      await logAudit({
        workspaceId: access.meeting.workspaceId,
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'ai_notes.generate',
        resourceType: 'meeting',
        resourceId: meetingId,
        metadata: {
          modelUsed: result.modelUsed,
          chunkCount: result.chunkCount,
          version: result.note.currentVersion,
          hostEmailStatus: result.hostDelivery.emailStatus,
        },
      });

      res.json({
        note: result.note,
        actionItems: result.actionItems,
        modelUsed: result.modelUsed,
        chunkCount: result.chunkCount,
        hostDelivery: result.hostDelivery,
        job: updatedJob ? formatJobPublic(updatedJob) : null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'EMPTY_TRANSCRIPT') {
        res.status(400).json({ error: 'Add or transcribe meeting dialogue before generating AI notes.' });
        return;
      }
      logEvent('error', 'ai.generate_notes_route_failed', { error: msg });
      res.status(502).json({ error: 'Unable to generate AI meeting notes right now.' });
    }
  });

  router.patch('/notes/:id', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      executiveSummary: z.string().optional(),
      discussionPoints: z.array(z.string()).optional(),
      decisions: z
        .array(z.object({ text: z.string(), uncertain: z.boolean(), owner: z.string().optional() }))
        .optional(),
      pendingQuestions: z.array(z.string()).optional(),
      followUps: z.array(z.string()).optional(),
      uncertainFlags: z.array(z.string()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid notes payload.' });
      return;
    }

    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid note ID.' });
        return;
      }
      const noteAccess = await canAccessNote(req.appUser!, id);
      if (!noteAccess.note) {
        res.status(404).json({ error: 'Meeting note not found.' });
        return;
      }
      if (!noteAccess.isHost) {
        res.status(403).json({ error: 'Only the host can edit meeting notes.' });
        return;
      }

      const updated = await db.transaction(async (tx) => {
        const nextVersion = (noteAccess.note!.currentVersion || 1) + 1;
        const [saved] = await tx
          .update(aiMeetingNotes)
          .set({
            ...parsed.data,
            currentVersion: nextVersion,
            updatedAt: new Date(),
          })
          .where(eq(aiMeetingNotes.id, id))
          .returning();
        const actions = await tx
          .select()
          .from(meetingActionItems)
          .where(eq(meetingActionItems.noteId, id));
        await createNoteVersionSnapshot(tx, {
          note: saved,
          actionItems: actions,
          changeReason: 'edited',
          createdBy: req.appUser!.id,
          versionNumber: nextVersion,
        });
        return saved;
      });

      res.json({ note: updated });
    } catch (err) {
      handleRouteError(res, err, 'Failed to save meeting notes.');
    }
  });

  router.post('/notes/:id/approve', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid note ID.' });
        return;
      }
      const noteAccess = await canAccessNote(req.appUser!, id);
      if (!noteAccess.note) {
        res.status(404).json({ error: 'Meeting note not found.' });
        return;
      }
      if (!noteAccess.isHost) {
        res.status(403).json({ error: 'Only the host can approve meeting notes.' });
        return;
      }

      const updated = await db.transaction(async (tx) => {
        const nextVersion = (noteAccess.note!.currentVersion || 1) + 1;
        const [saved] = await tx
          .update(aiMeetingNotes)
          .set({
            status: 'approved',
            currentVersion: nextVersion,
            approvedAt: new Date(),
            approvedBy: req.appUser!.id,
            updatedAt: new Date(),
          })
          .where(eq(aiMeetingNotes.id, id))
          .returning();
        const actions = await tx
          .select()
          .from(meetingActionItems)
          .where(eq(meetingActionItems.noteId, id));
        await createNoteVersionSnapshot(tx, {
          note: saved,
          actionItems: actions,
          changeReason: 'approved',
          createdBy: req.appUser!.id,
          versionNumber: nextVersion,
        });
        return saved;
      });

      await logAudit({
        workspaceId: noteAccess.meeting?.workspaceId ?? null,
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'ai_notes.approve',
        resourceType: 'ai_note',
        resourceId: id,
        metadata: { version: updated.currentVersion },
      });
      res.json({ note: updated });
    } catch (err) {
      handleRouteError(res, err, 'Failed to approve meeting note.');
    }
  });

  router.post('/notes/:id/share', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      emails: z.array(z.string().trim().email()).min(1).max(30),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide at least one valid recipient email.' });
      return;
    }

    try {
      const noteId = String(req.params['id']);
      if (!isUuid(noteId)) {
        res.status(400).json({ error: 'Invalid note ID.' });
        return;
      }
      const noteAccess = await canAccessNote(req.appUser!, noteId);
      if (!noteAccess.note) {
        res.status(404).json({ error: 'Meeting note not found.' });
        return;
      }
      if (!noteAccess.isHost) {
        res.status(403).json({ error: 'Only the host can share meeting notes.' });
        return;
      }
      const note = noteAccess.note;

      // Enforce host approval before sharing externally/with recipients
      if (note.status !== 'approved' && note.status !== 'shared') {
        res.status(409).json({
          error: 'Approve this meeting report before sharing it with participants.',
          code: 'APPROVAL_REQUIRED',
        });
        return;
      }

      const noteActions = await db
        .select()
        .from(meetingActionItems)
        .where(eq(meetingActionItems.noteId, noteId));

      const createdShares = [];
      let emailsSent = 0;
      let emailsFailed = 0;
      const smtpConfigured = isSmtpConfigured();

      for (const emailRaw of parsed.data.emails) {
        const email = emailRaw.toLowerCase();
        const recipientRows = await db.select().from(users).where(eq(users.email, email)).limit(1);
        const [share] = await db
          .insert(noteShares)
          .values({
            noteId,
            sharedWithEmail: email,
            sharedWithUserId: recipientRows[0]?.id ?? null,
            sharedBy: req.appUser!.id,
            permission: 'view',
          })
          .returning();
        createdShares.push(share);

        if (recipientRows[0]) {
          const [notif] = await db
            .insert(notifications)
            .values({
              userId: recipientRows[0].id,
              kind: 'note_shared',
              title: 'Meeting notes shared with you',
              body: `${req.appUser!.name} shared approved notes for "${noteAccess.meeting?.title || 'Meeting'}".`,
              linkPath: `/notes/${note.meetingId}`,
              read: false,
            })
            .returning();
          io.to(`user:${recipientRows[0].id}`).emit('notification:new', notif);
        }

        if (smtpConfigured) {
          const mailRes = await sendMeetingNotesEmail({
            to: email,
            meetingTitle: noteAccess.meeting?.title || 'Meeting',
            meetingCode: noteAccess.meeting?.code || '',
            note,
            actionItems: noteActions,
            isHostCopy: false,
            sharedByName: req.appUser!.name,
          });
          if (mailRes.sent) emailsSent += 1;
          else emailsFailed += 1;
        }
      }

      await db.transaction(async (tx) => {
        const nextVersion = (note.currentVersion || 1) + 1;
        const [saved] = await tx
          .update(aiMeetingNotes)
          .set({ status: 'shared', currentVersion: nextVersion, updatedAt: new Date() })
          .where(eq(aiMeetingNotes.id, noteId))
          .returning();
        await createNoteVersionSnapshot(tx, {
          note: saved,
          actionItems: noteActions,
          changeReason: 'shared',
          createdBy: req.appUser!.id,
          versionNumber: nextVersion,
        });
      });

      await logAudit({
        workspaceId: noteAccess.meeting?.workspaceId ?? null,
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'ai_notes.share',
        resourceType: 'ai_note',
        resourceId: noteId,
        metadata: { recipientCount: parsed.data.emails.length, smtpConfigured, emailsSent, emailsFailed },
      });

      res.json({ shares: createdShares, smtpConfigured, emailsSent, emailsFailed });
    } catch (err) {
      handleRouteError(res, err, 'Failed to share meeting notes.');
    }
  });

  router.post('/notes/:id/action-items', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      title: z.string().trim().min(2).max(240),
      assigneeName: z.string().trim().min(1).max(80).default('Unassigned'),
      dueDate: z.string().trim().max(80).optional().nullable(),
      uncertainDeadline: z.boolean().optional(),
      priority: z.enum(['low', 'medium', 'high']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid action item details.' });
      return;
    }

    try {
      const noteId = String(req.params['id']);
      if (!isUuid(noteId)) {
        res.status(400).json({ error: 'Invalid note ID.' });
        return;
      }
      const noteAccess = await canAccessNote(req.appUser!, noteId);
      if (!noteAccess.note) {
        res.status(404).json({ error: 'Meeting note not found.' });
        return;
      }
      if (!noteAccess.canAccess) {
        res.status(403).json({ error: 'Not authorized to add action items to this note.' });
        return;
      }
      const [item] = await db
        .insert(meetingActionItems)
        .values({
          noteId,
          meetingId: noteAccess.note.meetingId,
          title: parsed.data.title,
          assigneeName: parsed.data.assigneeName,
          dueDate: parsed.data.dueDate || null,
          uncertainDeadline: Boolean(parsed.data.uncertainDeadline),
          priority: parsed.data.priority ?? 'medium',
          status: 'open',
        })
        .returning();
      res.status(201).json({ actionItem: item });
    } catch (err) {
      handleRouteError(res, err, 'Failed to create action item.');
    }
  });

  router.patch('/action-items/:id', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      title: z.string().trim().min(2).max(240).optional(),
      assigneeName: z.string().trim().max(80).optional(),
      dueDate: z.string().trim().max(80).nullable().optional(),
      priority: z.enum(['low', 'medium', 'high']).optional(),
      status: z.enum(['open', 'in_progress', 'done']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid action item update.' });
      return;
    }

    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid action item ID.' });
        return;
      }
      const existing = await db
        .select()
        .from(meetingActionItems)
        .where(eq(meetingActionItems.id, id))
        .limit(1);
      if (!existing[0]) {
        res.status(404).json({ error: 'Action item not found.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, existing[0].meetingId);
      if (!access.canAccess) {
        res.status(403).json({ error: 'Not authorized to update this action item.' });
        return;
      }
      const [updated] = await db
        .update(meetingActionItems)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(eq(meetingActionItems.id, id))
        .returning();
      res.json({ actionItem: updated });
    } catch (err) {
      handleRouteError(res, err, 'Failed to update action item.');
    }
  });

  router.delete('/action-items/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid action item ID.' });
        return;
      }
      const existing = await db
        .select()
        .from(meetingActionItems)
        .where(eq(meetingActionItems.id, id))
        .limit(1);
      if (!existing[0]) {
        res.status(404).json({ error: 'Action item not found.' });
        return;
      }
      const access = await getMeetingAccess(req.appUser!, existing[0].meetingId);
      if (!access.canAccess) {
        res.status(403).json({ error: 'Not authorized to delete this action item.' });
        return;
      }
      await db.delete(meetingActionItems).where(eq(meetingActionItems.id, id));
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Failed to delete action item.');
    }
  });

  // ---------------- Whiteboards ----------------
  router.get('/whiteboards', requireAuth, async (req: AuthRequest, res) => {
    try {
      const u = req.appUser!;
      const { limit, offset } = buildPaginationParams(
        req.query['limit'] as string | undefined,
        req.query['offset'] as string | undefined,
        50,
        100,
      );
      const [accessibleIds, userWorkspaces] = await Promise.all([
        getAccessibleMeetingIds(u),
        getUserWorkspaces(u.id),
      ]);
      const wsIds = userWorkspaces.map((w) => w.id);
      const conds = [eq(whiteboards.ownerId, u.id)];
      if (accessibleIds.length > 0) conds.push(inArray(whiteboards.meetingId, accessibleIds));
      if (wsIds.length > 0) conds.push(inArray(whiteboards.workspaceId, wsIds));
      const whereClause = u.role === 'admin' ? undefined : or(...conds);

      const [totalRow, rows] = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` }).from(whiteboards).where(whereClause),
        db
          .select()
          .from(whiteboards)
          .where(whereClause)
          .orderBy(desc(whiteboards.updatedAt))
          .limit(limit)
          .offset(offset),
      ]);
      const total = totalRow[0]?.count ?? 0;

      res.json({
        whiteboards: rows,
        pagination: { limit, offset, total, hasMore: offset + rows.length < total },
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load whiteboards.');
    }
  });

  router.post('/whiteboards', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      title: z.string().trim().min(2).max(120),
      description: z.string().trim().max(300).optional(),
      meetingId: z.string().uuid().optional().nullable(),
      workspaceId: z.string().uuid().optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Whiteboard title is required.' });
      return;
    }

    try {
      let resolvedWorkspaceId: string | null = null;
      if (parsed.data.meetingId) {
        const access = await getMeetingAccess(req.appUser!, parsed.data.meetingId);
        if (!access.meeting || !access.canAccess) {
          res.status(403).json({ error: 'Not authorized to attach a whiteboard to this meeting.' });
          return;
        }
        resolvedWorkspaceId = access.meeting.workspaceId ?? null;
      } else if (parsed.data.workspaceId) {
        const wsCheck = await getWorkspaceMembership(req.appUser!, parsed.data.workspaceId);
        if (!wsCheck.workspace || !wsCheck.canAccess) {
          res.status(403).json({ error: 'Not authorized to create whiteboards in this workspace.' });
          return;
        }
        resolvedWorkspaceId = wsCheck.workspace.id;
      }
      if (!resolvedWorkspaceId) {
        const ws = await ensureUserWorkspace(req.appUser!);
        resolvedWorkspaceId = ws.id;
      }

      const [board] = await db
        .insert(whiteboards)
        .values({
          workspaceId: resolvedWorkspaceId,
          title: parsed.data.title,
          description: parsed.data.description || '',
          meetingId: parsed.data.meetingId || null,
          ownerId: req.appUser!.id,
        })
        .returning();
      res.status(201).json({ whiteboard: board });
    } catch (err) {
      handleRouteError(res, err, 'Failed to create whiteboard.');
    }
  });

  router.get('/whiteboards/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid whiteboard ID.' });
        return;
      }
      const access = await canAccessWhiteboard(req.appUser!, id);
      if (!access.board) {
        res.status(404).json({ error: 'Whiteboard not found.' });
        return;
      }
      if (!access.canAccess) {
        res.status(403).json({ error: 'Not authorized to view this whiteboard.' });
        return;
      }
      const state = await loadWhiteboardState(id);
      const ops = state.items.map((item, idx) => ({
        id: `hydrated-${state.snapshotVersion}-${idx}`,
        opId: `hydrated-${state.snapshotVersion}-${item.id}`,
        whiteboardId: id,
        type: 'create',
        payload: item,
        seq: state.latestSeq,
      }));
      res.json({
        whiteboard: access.board,
        ops,
        snapshot: {
          version: state.snapshotVersion,
          opsAfterSnapshot: state.opsAfterSnapshot,
          latestSeq: state.latestSeq,
        },
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load whiteboard.');
    }
  });

  router.post('/whiteboards/:id/ops', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      opId: z.string().min(4).max(120),
      type: z.enum(['create', 'update', 'delete', 'clear']),
      payload: z.record(z.string(), z.unknown()),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid whiteboard operation.' });
      return;
    }

    try {
      const whiteboardId = String(req.params['id']);
      if (!isUuid(whiteboardId)) {
        res.status(400).json({ error: 'Invalid whiteboard ID.' });
        return;
      }
      const access = await canAccessWhiteboard(req.appUser!, whiteboardId);
      if (!access.board) {
        res.status(404).json({ error: 'Whiteboard not found.' });
        return;
      }
      if (!access.canAccess) {
        res.status(403).json({ error: 'Not authorized to edit this whiteboard.' });
        return;
      }

      const inserted = await db.transaction(async (tx) => {
        const [maxRow] = await tx
          .select({ maxSeq: sql<number>`coalesce(max(${whiteboardOperations.seq}), 0)::int` })
          .from(whiteboardOperations)
          .where(eq(whiteboardOperations.whiteboardId, whiteboardId));
        const nextSeq = (maxRow?.maxSeq ?? 0) + 1;

        const [row] = await tx
          .insert(whiteboardOperations)
          .values({
            whiteboardId,
            opId: parsed.data.opId,
            seq: nextSeq,
            userId: req.appUser!.id,
            userName: req.appUser!.name,
            type: parsed.data.type,
            payload: parsed.data.payload,
          })
          .onConflictDoNothing()
          .returning();

        await tx
          .update(whiteboards)
          .set({ updatedAt: new Date() })
          .where(eq(whiteboards.id, whiteboardId));

        return row ?? null;
      });

      let compaction = null;
      if (inserted) {
        io.to(`board:${whiteboardId}`).emit('whiteboard:op', inserted);
        compaction = await compactWhiteboardNow(whiteboardId, req.appUser!.id, false).catch(() => null);
      }

      res.status(201).json({
        op: inserted ?? parsed.data,
        deduplicated: !inserted,
        ...(compaction?.compacted ? { compacted: compaction } : {}),
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to persist whiteboard operation.');
    }
  });

  router.post('/whiteboards/:id/compact', requireAuth, async (req: AuthRequest, res) => {
    try {
      const whiteboardId = String(req.params['id']);
      if (!isUuid(whiteboardId)) {
        res.status(400).json({ error: 'Invalid whiteboard ID.' });
        return;
      }
      const access = await canAccessWhiteboard(req.appUser!, whiteboardId);
      if (!access.board || !access.canAccess) {
        res.status(access.board ? 403 : 404).json({ error: 'Not authorized to compact this whiteboard.' });
        return;
      }
      const result = await compactWhiteboardNow(whiteboardId, req.appUser!.id, true);
      res.json(result);
    } catch (err) {
      handleRouteError(res, err, 'Failed to compact whiteboard history.');
    }
  });

  router.delete('/whiteboards/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid whiteboard ID.' });
        return;
      }
      const rows = await db.select().from(whiteboards).where(eq(whiteboards.id, id)).limit(1);
      if (!rows[0]) {
        res.status(404).json({ error: 'Whiteboard not found.' });
        return;
      }
      if (rows[0].ownerId !== req.appUser!.id && req.appUser!.role !== 'admin') {
        res.status(403).json({ error: 'Only the owner can delete this whiteboard.' });
        return;
      }
      await db.delete(whiteboards).where(eq(whiteboards.id, id));
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Failed to delete whiteboard.');
    }
  });

  // ---------------- Shared Files ----------------
  router.get('/files', requireAuth, async (req: AuthRequest, res) => {
    try {
      const u = req.appUser!;
      const { limit, offset } = buildPaginationParams(
        req.query['limit'] as string | undefined,
        req.query['offset'] as string | undefined,
        50,
        100,
      );
      const [accessibleIds, userWorkspaces] = await Promise.all([
        getAccessibleMeetingIds(u),
        getUserWorkspaces(u.id),
      ]);
      const wsIds = userWorkspaces.map((w) => w.id);
      const conditions = [eq(sharedFiles.ownerId, u.id)];
      if (wsIds.length > 0) {
        const teamCond = and(eq(sharedFiles.visibility, 'team'), inArray(sharedFiles.workspaceId, wsIds));
        if (teamCond) conditions.push(teamCond);
      }
      if (accessibleIds.length > 0) {
        const meetingCond = and(eq(sharedFiles.visibility, 'meeting'), inArray(sharedFiles.meetingId, accessibleIds));
        if (meetingCond) conditions.push(meetingCond);
      }
      const whereClause = u.role === 'admin' ? undefined : or(...conditions);

      const [totalRow, rows] = await Promise.all([
        db.select({ count: sql<number>`count(*)::int` }).from(sharedFiles).where(whereClause),
        db
          .select({
            id: sharedFiles.id,
            workspaceId: sharedFiles.workspaceId,
            meetingId: sharedFiles.meetingId,
            ownerId: sharedFiles.ownerId,
            originalName: sharedFiles.originalName,
            mimeType: sharedFiles.mimeType,
            sizeBytes: sharedFiles.sizeBytes,
            visibility: sharedFiles.visibility,
            storageBackend: sharedFiles.storageBackend,
            createdAt: sharedFiles.createdAt,
            ownerName: users.name,
          })
          .from(sharedFiles)
          .innerJoin(users, eq(sharedFiles.ownerId, users.id))
          .where(whereClause)
          .orderBy(desc(sharedFiles.createdAt))
          .limit(limit)
          .offset(offset),
      ]);

      const total = totalRow[0]?.count ?? 0;
      res.json({
        files: rows,
        pagination: { limit, offset, total, hasMore: offset + rows.length < total },
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load shared files.');
    }
  });

  router.post('/files', requireAuth, (req: AuthRequest, res) => {
    upload.single('file')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        const message = uploadErr instanceof Error ? uploadErr.message : 'File upload failed.';
        res.status(400).json({ error: message });
        return;
      }
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No file attached.' });
        return;
      }

      try {
        const visibility = ['private', 'meeting', 'team'].includes(String(req.body?.visibility))
          ? String(req.body.visibility)
          : 'team';
        const meetingId =
          req.body?.meetingId && isUuid(String(req.body.meetingId))
            ? String(req.body.meetingId)
            : null;
        let resolvedWorkspaceId: string | null = null;
        if (meetingId) {
          const access = await getMeetingAccess(req.appUser!, meetingId);
          if (!access.meeting || !access.canAccess) {
            try {
              const p = resolveSafeUploadPath(file.filename);
              if (fs.existsSync(p)) fs.unlinkSync(p);
            } catch {
              // ignore cleanup error
            }
            res.status(403).json({ error: 'Not authorized to attach files to this meeting.' });
            return;
          }
          resolvedWorkspaceId = access.meeting.workspaceId ?? null;
        }
        if (!resolvedWorkspaceId && req.body?.workspaceId && isUuid(String(req.body.workspaceId))) {
          const wsCheck = await getWorkspaceMembership(req.appUser!, String(req.body.workspaceId));
          if (!wsCheck.workspace || !wsCheck.canAccess) {
            try {
              const p = resolveSafeUploadPath(file.filename);
              if (fs.existsSync(p)) fs.unlinkSync(p);
            } catch {
              // ignore
            }
            res.status(403).json({ error: 'Not authorized to upload files to this workspace.' });
            return;
          }
          resolvedWorkspaceId = wsCheck.workspace.id;
        }
        if (!resolvedWorkspaceId) {
          const ws = await ensureUserWorkspace(req.appUser!);
          resolvedWorkspaceId = ws.id;
        }

        const contentCheck = await inspectUploadedFileContent(
          file.filename,
          file.originalname,
          file.mimetype || 'application/octet-stream',
        );
        if (!contentCheck.ok) {
          try {
            const p = resolveSafeUploadPath(file.filename);
            if (fs.existsSync(p)) fs.unlinkSync(p);
          } catch {
            // ignore cleanup error
          }
          await logAudit({
            actorId: req.appUser!.id,
            actorEmail: req.appUser!.email,
            action: 'file.upload_rejected',
            resourceType: 'file',
            metadata: { reason: contentCheck.error || 'content_validation_failed' },
          });
          res.status(400).json({ error: contentCheck.error || 'File content rejected for safety.' });
          return;
        }

        const [saved] = await db
          .insert(sharedFiles)
          .values({
            workspaceId: resolvedWorkspaceId,
            meetingId,
            ownerId: req.appUser!.id,
            originalName: sanitizeCsvOrFilename(file.originalname),
            storedName: file.filename,
            mimeType: file.mimetype || 'application/octet-stream',
            sizeBytes: file.size,
            visibility,
            storageBackend: 'local',
          })
          .returning();

        await logAudit({
          workspaceId: resolvedWorkspaceId,
          actorId: req.appUser!.id,
          actorEmail: req.appUser!.email,
          action: 'file.upload',
          resourceType: 'file',
          resourceId: saved.id,
          metadata: { sizeBytes: saved.sizeBytes, mimeType: saved.mimeType },
        });

        res.status(201).json({ file: saved });
      } catch (err) {
        try {
          const p = resolveSafeUploadPath(file.filename);
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {
          // ignore cleanup error
        }
        handleRouteError(res, err, 'Failed to save uploaded file metadata.');
      }
    });
  });

  router.get('/files/:id/preview', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid file ID.' });
        return;
      }
      const rows = await db.select().from(sharedFiles).where(eq(sharedFiles.id, id)).limit(1);
      const file = rows[0];
      if (!file) {
        res.status(404).json({ error: 'File not found.' });
        return;
      }
      if (!(await canAccessFile(req.appUser!, file))) {
        res.status(403).json({ error: 'You do not have permission to view this file.' });
        return;
      }

      const filePath = resolveSafeUploadPath(file.storedName);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'File content is unavailable on disk.' });
        return;
      }

      const isText =
        file.mimeType.startsWith('text/') ||
        file.mimeType === 'application/json' ||
        /\.(md|txt|csv|json)$/i.test(file.originalName);

      if (isText) {
        const text = fs.readFileSync(filePath, 'utf8').slice(0, 12000);
        res.json({ kind: 'text', text, file });
        return;
      }

      const safeImageMimes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
      if (safeImageMimes.has(file.mimeType.toLowerCase())) {
        const base64 = fs.readFileSync(filePath).toString('base64');
        res.json({ kind: 'image', dataUrl: `data:${file.mimeType.toLowerCase()};base64,${base64}`, file });
        return;
      }

      res.json({ kind: 'binary', file });
    } catch (err) {
      handleRouteError(res, err, 'Unable to preview file.');
    }
  });

  router.get('/files/:id/download', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid file ID.' });
        return;
      }
      const rows = await db.select().from(sharedFiles).where(eq(sharedFiles.id, id)).limit(1);
      const file = rows[0];
      if (!file) {
        res.status(404).json({ error: 'File not found.' });
        return;
      }
      if (!(await canAccessFile(req.appUser!, file))) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      const filePath = resolveSafeUploadPath(file.storedName);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'File content unavailable.' });
        return;
      }
      await logAudit({
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'file.download',
        resourceType: 'file',
        resourceId: file.id,
      });
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.download(filePath, sanitizeCsvOrFilename(file.originalName));
    } catch (err) {
      handleRouteError(res, err, 'Unable to download file.');
    }
  });

  router.patch('/files/:id', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({ visibility: z.enum(['private', 'meeting', 'team']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid visibility option.' });
      return;
    }
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid file ID.' });
        return;
      }
      const [updated] = await db
        .update(sharedFiles)
        .set({ visibility: parsed.data.visibility })
        .where(and(eq(sharedFiles.id, id), eq(sharedFiles.ownerId, req.appUser!.id)))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'File not found or not owned by you.' });
        return;
      }
      res.json({ file: updated });
    } catch (err) {
      handleRouteError(res, err, 'Failed to update file permissions.');
    }
  });

  router.delete('/files/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid file ID.' });
        return;
      }
      const rows = await db.select().from(sharedFiles).where(eq(sharedFiles.id, id)).limit(1);
      const file = rows[0];
      if (!file) {
        res.status(404).json({ error: 'File not found.' });
        return;
      }
      if (file.ownerId !== req.appUser!.id && req.appUser!.role !== 'admin') {
        res.status(403).json({ error: 'Only the owner can delete this file.' });
        return;
      }
      try {
        const p = resolveSafeUploadPath(file.storedName);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // Ignore missing disk artifact during DB cleanup
      }
      await db.delete(sharedFiles).where(eq(sharedFiles.id, id));
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Failed to delete file.');
    }
  });

  // ---------------- Contacts, Notifications & Abuse Reporting ----------------
  router.get('/contacts', requireAuth, async (req: AuthRequest, res) => {
    try {
      const u = req.appUser!;
      const isDemoUser = u.authProvider === 'demo';
      const rows = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          title: users.title,
          department: users.department,
          avatarUrl: users.avatarUrl,
          role: users.role,
          status: users.status,
        })
        .from(users)
        .where(
          u.role === 'admin'
            ? undefined
            : isDemoUser
              ? eq(users.authProvider, 'demo')
              : ne(users.authProvider, 'demo'),
        )
        .orderBy(users.name);
      res.json({ contacts: rows });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load contacts.');
    }
  });

  router.get('/notifications', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rows = await db
        .select()
        .from(notifications)
        .where(eq(notifications.userId, req.appUser!.id))
        .orderBy(desc(notifications.createdAt))
        .limit(50);
      res.json({ notifications: rows });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load notifications.');
    }
  });

  router.patch('/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid notification ID.' });
        return;
      }
      await db
        .update(notifications)
        .set({ read: true })
        .where(and(eq(notifications.id, id), eq(notifications.userId, req.appUser!.id)));
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Failed to mark notification read.');
    }
  });

  router.post('/notifications/read-all', requireAuth, async (req: AuthRequest, res) => {
    try {
      await db
        .update(notifications)
        .set({ read: true })
        .where(eq(notifications.userId, req.appUser!.id));
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Failed to mark notifications read.');
    }
  });

  router.post('/reports', requireAuth, async (req: AuthRequest, res) => {
    const schema = z.object({
      targetType: z.enum(['meeting', 'user', 'file', 'note']),
      targetId: z.string().max(120).optional(),
      reason: z.string().trim().min(3).max(160),
      details: z.string().trim().max(1200).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please complete the report reason.' });
      return;
    }
    try {
      const [report] = await db
        .insert(abuseReports)
        .values({
          reporterId: req.appUser!.id,
          reporterEmail: req.appUser!.email,
          targetType: parsed.data.targetType,
          targetId: parsed.data.targetId || null,
          reason: parsed.data.reason,
          details: parsed.data.details || '',
        })
        .returning();
      res.status(201).json({ report });
    } catch (err) {
      handleRouteError(res, err, 'Failed to submit abuse report.');
    }
  });

  // ---------------- Admin Console (RBAC Protected) ----------------
  router.get('/admin/overview', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const { limit, offset } = buildPaginationParams(
        req.query['limit'] as string | undefined,
        req.query['offset'] as string | undefined,
        50,
        100,
      );
      const [
        allUsers,
        allMeetings,
        logs,
        reports,
        filesStats,
        notesStats,
        wsStats,
        aiJobsStats,
      ] = await Promise.all([
        db
          .select({
            id: users.id,
            name: users.name,
            email: users.email,
            role: users.role,
            status: users.status,
            authProvider: users.authProvider,
            emailVerified: users.emailVerified,
            createdAt: users.createdAt,
          })
          .from(users)
          .orderBy(desc(users.createdAt))
          .limit(limit)
          .offset(offset),
        db.select().from(meetings).orderBy(desc(meetings.createdAt)).limit(limit).offset(offset),
        db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(limit).offset(offset),
        db.select().from(abuseReports).orderBy(desc(abuseReports.createdAt)).limit(limit).offset(offset),
        db.select({ count: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(size_bytes),0)::int` }).from(sharedFiles),
        db.select({ count: sql<number>`count(*)::int` }).from(aiMeetingNotes),
        db.select({ count: sql<number>`count(*)::int` }).from(workspaces),
        db
          .select({
            total: sql<number>`count(*)::int`,
            failed: sql<number>`count(*) filter (where status = 'failed')::int`,
          })
          .from(aiJobs),
      ]);

      res.json({
        analytics: {
          totalUsers: allUsers.length,
          activeUsers: allUsers.filter((u) => u.status === 'active').length,
          totalMeetings: allMeetings.length,
          liveMeetings: allMeetings.filter((m) => m.status === 'live').length,
          aiNotesGenerated: notesStats[0]?.count ?? 0,
          workspacesCount: wsStats[0]?.count ?? 0,
          aiJobsTotal: aiJobsStats[0]?.total ?? 0,
          aiJobsFailed: aiJobsStats[0]?.failed ?? 0,
          filesStored: filesStats[0]?.count ?? 0,
          storageBytes: filesStats[0]?.bytes ?? 0,
          openReports: reports.filter((r) => r.status === 'open').length,
        },
        users: allUsers,
        meetings: allMeetings,
        auditLogs: logs,
        reports,
        pagination: { limit, offset },
        health: {
          uptimeSeconds: Math.floor(process.uptime()),
          database: 'connected',
          realtimeSockets: io.engine.clientsCount,
          livekitConfigured: isLiveKitConfigured(),
          s3Configured: Boolean(process.env['S3_BUCKET']),
          redisConfigured: Boolean(process.env['REDIS_URL']),
        },
      });
    } catch (err) {
      handleRouteError(res, err, 'Failed to load administrator overview.');
    }
  });

  router.patch('/admin/users/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const schema = z.object({
      role: z.enum(['user', 'host', 'admin']).optional(),
      status: z.enum(['active', 'suspended']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid user update.' });
      return;
    }

    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid user ID.' });
        return;
      }
      const [updated] = await db
        .update(users)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(eq(users.id, id))
        .returning({
          id: users.id,
          name: users.name,
          email: users.email,
          role: users.role,
          status: users.status,
        });
      if (!updated) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      if (parsed.data.status === 'suspended') {
        await revokeAllUserSessions(id);
      }
      await logAudit({
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'admin.user_update',
        resourceType: 'user',
        resourceId: id,
        metadata: parsed.data,
      });
      res.json({ user: updated });
    } catch (err) {
      handleRouteError(res, err, 'Failed to update user status.');
    }
  });

  router.delete('/admin/meetings/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid meeting ID.' });
        return;
      }
      await db.delete(meetings).where(eq(meetings.id, id));
      await logAudit({
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'admin.meeting_delete',
        resourceType: 'meeting',
        resourceId: id,
      });
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Failed to remove meeting.');
    }
  });

  router.patch('/admin/reports/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const schema = z.object({ status: z.enum(['open', 'reviewing', 'resolved']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid report status.' });
      return;
    }
    try {
      const id = String(req.params['id']);
      if (!isUuid(id)) {
        res.status(400).json({ error: 'Invalid report ID.' });
        return;
      }
      const [updated] = await db
        .update(abuseReports)
        .set({ status: parsed.data.status })
        .where(eq(abuseReports.id, id))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Report not found.' });
        return;
      }
      await logAudit({
        actorId: req.appUser!.id,
        actorEmail: req.appUser!.email,
        action: 'admin.report_update',
        resourceType: 'abuse_report',
        resourceId: id,
        metadata: { status: parsed.data.status },
      });
      res.json({ report: updated });
    } catch (err) {
      handleRouteError(res, err, 'Failed to update report status.');
    }
  });

  return router;
}
