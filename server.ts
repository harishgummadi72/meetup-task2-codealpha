import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { db } from './src/db/index.ts';
import { meetings, users } from './src/db/schema.ts';
import { canAccessWhiteboard, getMeetingAccess } from './src/server/access.ts';
import {
  resolveSessionFromCookieHeader,
  resolveUserFromToken,
  type AppUser,
} from './src/server/auth.ts';
import { recoverInterruptedAiJobs } from './src/server/aiPipeline.ts';
import { deleteLiveKitRoom } from './src/server/livekit.ts';
import { logEvent } from './src/server/logger.ts';
import { createApiRouter, type RoomLifecycleController } from './src/server/routes.ts';
import { getSessionSecret } from './src/server/security.ts';
import { seedDemoPeers } from './src/server/seed.ts';
import {
  computeHostLifecycleTransition,
  createEventRateLimiter,
  type HostPresenceStatus,
  type RoomRole,
} from './src/utils/meetingRoomLogic.ts';
import { buildAllowedFrameAncestors, isAllowedOrigin } from './src/utils/securityPolicy.ts';

const PORT = Number(process.env['PORT'] || 3000);
const isProduction = process.env['NODE_ENV'] === 'production';
const HOST_GRACE_PERIOD_MS = Number(process.env['HOST_GRACE_PERIOD_MS'] || 120_000);

function isAllowedSocketOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  return isAllowedOrigin(origin, undefined, process.env['APP_URL']);
}

function buildLiveKitConnectOrigins(): string[] {
  const raw = process.env['LIVEKIT_URL']?.trim();
  if (!raw) return [];
  try {
    const u = new URL(raw);
    const httpOrigin = u.origin.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
    const wsOrigin = u.origin.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    return Array.from(new Set([httpOrigin, wsOrigin]));
  } catch {
    return [];
  }
}

const roomJoinSchema = z.object({
  code: z.string().trim().min(1).max(40),
  micOn: z.boolean().optional(),
  camOn: z.boolean().optional(),
});

const roomLeaveSchema = z.object({
  code: z.string().trim().min(1).max(40),
});

const roomMediaStateSchema = z.object({
  code: z.string().trim().min(1).max(40),
  micOn: z.boolean().optional(),
  camOn: z.boolean().optional(),
  screenSharing: z.boolean().optional(),
  handRaised: z.boolean().optional(),
});

const roomTypingSchema = z.object({
  code: z.string().trim().min(1).max(40),
  typing: z.boolean(),
});

const whiteboardJoinSchema = z.object({
  boardId: z.string().uuid(),
});

const whiteboardCursorSchema = z.object({
  boardId: z.string().uuid(),
  x: z.number().finite().min(-10000).max(10000),
  y: z.number().finite().min(-10000).max(10000),
  color: z.string().max(32).optional(),
});

const RATE_RULES = {
  roomJoin: { maxEvents: 10, windowMs: 10_000 },
  mediaState: { maxEvents: 30, windowMs: 10_000 },
  typing: { maxEvents: 20, windowMs: 10_000 },
  boardJoin: { maxEvents: 10, windowMs: 10_000 },
  boardCursor: { maxEvents: 60, windowMs: 2_000 },
};

async function bootstrap() {
  // Validate managed SESSION_SECRET early (fails fast in production if missing or weak)
  getSessionSecret();

  const app = express();
  app.set('trust proxy', 1);

  const frameAncestors = buildAllowedFrameAncestors(process.env['ALLOWED_FRAME_ANCESTORS']);
  const livekitOrigins = buildLiveKitConnectOrigins();
  const scriptSrc = [
    "'self'",
    // Vite dev server requires inline script preamble for React refresh / module transform
    ...(isProduction ? [] : ["'unsafe-inline'", "'unsafe-eval'"]),
    'https://apis.google.com',
    'https://www.gstatic.com',
  ];

  app.use(
    helmet({
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      crossOriginResourcePolicy: { policy: 'same-site' },
      frameguard: false, // Controlled explicitly by CSP frame-ancestors below
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts: isProduction
        ? { maxAge: 31_536_000, includeSubDomains: true, preload: false }
        : false,
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc,
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https://lh3.googleusercontent.com', 'https://*.googleusercontent.com'],
          mediaSrc: ["'self'", 'blob:', 'mediastream:'],
          connectSrc: [
            "'self'",
            'ws:',
            'wss:',
            'https://identitytoolkit.googleapis.com',
            'https://securetoken.googleapis.com',
            'https://www.googleapis.com',
            'https://firebaseinstallations.googleapis.com',
            'https://*.firebaseio.com',
            'https://*.firebaseapp.com',
            'https://*.google.com',
            ...livekitOrigins,
          ],
          frameSrc: [
            "'self'",
            'https://*.firebaseapp.com',
            'https://accounts.google.com',
            'https://apis.google.com',
          ],
          workerSrc: ["'self'", 'blob:'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors,
        },
      },
    }),
  );

  app.use((req, res, next) => {
    const start = Date.now();
    const incomingId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : undefined;
    const requestId = incomingId && incomingId.length <= 64 ? incomingId : `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    res.setHeader('X-Request-Id', requestId);
    res.setHeader(
      'Permissions-Policy',
      'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()',
    );
    res.on('finish', () => {
      if (req.path.startsWith('/api/')) {
        logEvent(res.statusCode >= 500 ? 'error' : 'info', 'http.request', {
          requestId,
          method: req.method,
          path: req.path,
          status: res.statusCode,
          latencyMs: Date.now() - start,
        });
      }
    });
    next();
  });

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 180,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please slow down briefly.' },
  });

  const server = http.createServer(app);

  // Socket.IO handles application-level real-time events strictly.
  // Multi-user audio/video/screen transport is handled exclusively by LiveKit SFU.
  const io = new SocketIOServer(server, {
    cors: {
      origin: (origin, callback) => {
        if (isAllowedSocketOrigin(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Origin not allowed'));
        }
      },
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  });

  interface RoomPeerState {
    socketId: string;
    userId: string;
    name: string;
    avatarUrl: string | null;
    role: RoomRole;
    actingHost: boolean;
    micOn: boolean;
    camOn: boolean;
    screenSharing: boolean;
    handRaised: boolean;
  }

  interface RoomLifecycleMeta {
    meetingId: string;
    code: string;
    hostId: string;
    hostName: string;
    status: HostPresenceStatus;
    graceUntilMs: number | null;
    actingHostUserId: string | null;
    graceTimer: NodeJS.Timeout | null;
  }

  const roomPresence = new Map<string, Map<string, RoomPeerState>>();
  const roomMetaMap = new Map<string, RoomLifecycleMeta>();
  const limiter = createEventRateLimiter();

  function getPresencePayload(code: string): RoomPeerState[] {
    const map = roomPresence.get(code);
    const meta = roomMetaMap.get(code);
    if (!map) return [];
    return Array.from(map.values()).map((peer) => ({
      ...peer,
      actingHost: Boolean(meta?.actingHostUserId && peer.userId === meta.actingHostUserId),
    }));
  }

  function emitHostStatus(meta: RoomLifecycleMeta) {
    io.to(`room:${meta.code}`).emit('meeting:host-status', {
      code: meta.code,
      status: meta.status,
      graceUntilMs: meta.graceUntilMs,
      actingHostUserId: meta.actingHostUserId,
      hostName: meta.hostName,
    });
  }

  async function finalizeRoomEnd(code: string, reason: 'host_ended' | 'grace_expired') {
    const meta = roomMetaMap.get(code);
    if (meta?.graceTimer) {
      clearTimeout(meta.graceTimer);
      meta.graceTimer = null;
    }
    if (meta) {
      meta.status = 'ended';
      meta.graceUntilMs = null;
      meta.actingHostUserId = null;
      await db
        .update(meetings)
        .set({ status: 'ended', endedAt: new Date(), updatedAt: new Date() })
        .where(eq(meetings.id, meta.meetingId))
        .catch(() => {});
    }
    await deleteLiveKitRoom(code).catch(() => {});
    io.to(`room:${code}`).emit('meeting:updated', { status: 'ended' });
    io.to(`room:${code}`).emit('meeting:ended', { code, reason });
    roomMetaMap.delete(code);
  }

  async function reconcileRoomLifecycle(
    code: string,
    opts: { graceExpired?: boolean; explicitEnd?: boolean } = {},
  ) {
    const meta = roomMetaMap.get(code);
    if (!meta) {
      if (opts.explicitEnd) {
        await deleteLiveKitRoom(code).catch(() => {});
        io.to(`room:${code}`).emit('meeting:updated', { status: 'ended' });
        io.to(`room:${code}`).emit('meeting:ended', { code, reason: 'host_ended' });
      }
      return;
    }

    const peers = roomPresence.get(code);
    const peerValues = peers ? Array.from(peers.values()) : [];
    const hostConnected = peerValues.some((p) => p.userId === meta.hostId);
    const activeCohostUserIds = Array.from(
      new Set(peerValues.filter((p) => p.role === 'cohost' && p.userId !== meta.hostId).map((p) => p.userId)),
    );

    const decision = computeHostLifecycleTransition({
      hostConnected,
      activeCohostUserIds,
      activeParticipantCount: peerValues.length,
      graceExpired: Boolean(opts.graceExpired),
      explicitEnd: Boolean(opts.explicitEnd),
      gracePeriodMs: HOST_GRACE_PERIOD_MS,
      existingGraceUntilMs: meta.graceUntilMs,
    });

    if (decision.shouldCancelExpiry && meta.graceTimer) {
      clearTimeout(meta.graceTimer);
      meta.graceTimer = null;
    }

    meta.status = decision.status;
    meta.graceUntilMs = decision.graceUntilMs;
    meta.actingHostUserId = decision.actingHostUserId;

    if (decision.shouldEndRoom) {
      await finalizeRoomEnd(code, opts.explicitEnd ? 'host_ended' : 'grace_expired');
      return;
    }

    if (decision.shouldScheduleExpiry && decision.graceUntilMs) {
      const waitMs = Math.max(1000, decision.graceUntilMs - Date.now());
      meta.graceTimer = setTimeout(() => {
        void reconcileRoomLifecycle(code, { graceExpired: true });
      }, waitMs);
    }

    emitHostStatus(meta);
    io.to(`room:${code}`).emit('room:presence', { code, peers: getPresencePayload(code) });
  }

  const roomLifecycle: RoomLifecycleController = {
    async markExplicitEnd(code: string) {
      await reconcileRoomLifecycle(code, { explicitEnd: true });
    },
    syncParticipantRole(code: string, userId: string, role: RoomRole) {
      const peersMap = roomPresence.get(code);
      if (peersMap) {
        let changed = false;
        for (const [sid, peer] of peersMap.entries()) {
          if (peer.userId === userId) {
            peersMap.set(sid, { ...peer, role });
            changed = true;
          }
        }
        if (changed) {
          io.to(`room:${code}`).emit('room:role-updated', { code, userId, role });
          io.to(`room:${code}`).emit('room:presence', { code, peers: getPresencePayload(code) });
        }
      }
      void reconcileRoomLifecycle(code);
    },
    getRoomMeta(code: string) {
      const meta = roomMetaMap.get(code);
      if (!meta) return null;
      return {
        status: meta.status,
        graceUntilMs: meta.graceUntilMs,
        actingHostUserId: meta.actingHostUserId,
        hostName: meta.hostName,
      };
    },
  };

  io.use(async (socket, next) => {
    try {
      // 1) Preferred unified path: HTTP-only `meetup_session` cookie
      const cookieSess = await resolveSessionFromCookieHeader(socket.handshake.headers.cookie);
      if (cookieSess) {
        socket.data.user = cookieSess.user;
        socket.data.sessionId = cookieSess.id;
        next();
        return;
      }

      // 2) Fallback: explicit auth token for programmatic clients / integration tests
      const token = typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : '';
      if (!token) {
        next(new Error('Authentication required'));
        return;
      }
      const user = await resolveUserFromToken(token);
      if (!user) {
        next(new Error('Invalid session'));
        return;
      }
      socket.data.user = user;
      next();
    } catch {
      next(new Error('Session verification error'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as AppUser;
    socket.join(`user:${user.id}`);

    const joinedRooms = new Set<string>();
    const joinedBoards = new Set<string>();

    function allowEvent(eventKey: string, rule: { maxEvents: number; windowMs: number }, target: 'room' | 'board'): boolean {
      const ok = limiter.allow(`${socket.id}:${eventKey}`, rule);
      if (!ok) {
        socket.emit(target === 'room' ? 'room:error' : 'whiteboard:error', {
          error: 'Too many events. Please slow down briefly.',
          code: 'RATE_LIMITED',
        });
      }
      return ok;
    }

    socket.on('room:join', async (rawPayload: unknown) => {
      if (!allowEvent('room:join', RATE_RULES.roomJoin, 'room')) return;
      const parsed = roomJoinSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit('room:error', { error: 'Invalid room join request.', code: 'INVALID_PAYLOAD' });
        return;
      }

      let code: string;
      let role: RoomRole;
      let meetingId: string;
      let hostId: string;
      let hostName = 'Host';
      try {
        const access = await getMeetingAccess(user, parsed.data.code);
        if (!access.meeting || !access.canAccess || !access.role) {
          socket.emit('room:error', {
            error: 'Not authorized to join this meeting room.',
            code: 'FORBIDDEN',
          });
          return;
        }
        code = access.meeting.code;
        role = access.role;
        meetingId = access.meeting.id;
        hostId = access.meeting.hostId;
        if (access.meeting.hostId === user.id) {
          hostName = user.name;
        } else if (roomMetaMap.has(code)) {
          hostName = roomMetaMap.get(code)!.hostName;
        } else {
          const hostRows = await db
            .select({ name: users.name })
            .from(users)
            .where(eq(users.id, hostId))
            .limit(1);
          if (hostRows[0]?.name) hostName = hostRows[0].name;
        }
      } catch {
        socket.emit('room:error', { error: 'Unable to verify meeting access.', code: 'SERVER_ERROR' });
        return;
      }

      const roomKey = `room:${code}`;
      socket.join(roomKey);
      joinedRooms.add(code);

      if (!roomMetaMap.has(code)) {
        roomMetaMap.set(code, {
          meetingId,
          code,
          hostId,
          hostName,
          status: hostId === user.id ? 'present' : 'reconnecting',
          graceUntilMs: null,
          actingHostUserId: null,
          graceTimer: null,
        });
      }

      if (!roomPresence.has(code)) {
        roomPresence.set(code, new Map());
      }

      // Never trust client-supplied userId, name, avatarUrl, or role
      const peer: RoomPeerState = {
        socketId: socket.id,
        userId: user.id,
        name: user.name,
        avatarUrl: user.avatarUrl,
        role,
        actingHost: false,
        micOn: Boolean(parsed.data.micOn),
        camOn: Boolean(parsed.data.camOn),
        screenSharing: false,
        handRaised: false,
      };
      roomPresence.get(code)!.set(socket.id, peer);

      await reconcileRoomLifecycle(code);
      socket.to(roomKey).emit('room:peer-joined', { ...peer });
    });

    socket.on('room:leave', async (rawPayload: unknown) => {
      const parsed = roomLeaveSchema.safeParse(rawPayload);
      if (!parsed.success) return;
      const requested = parsed.data.code.toUpperCase();
      if (!joinedRooms.has(requested)) return;

      joinedRooms.delete(requested);
      socket.leave(`room:${requested}`);

      const peersMap = roomPresence.get(requested);
      if (peersMap) {
        peersMap.delete(socket.id);
        if (peersMap.size === 0) roomPresence.delete(requested);
      }
      socket.to(`room:${requested}`).emit('room:peer-left', { socketId: socket.id, userId: user.id });
      await reconcileRoomLifecycle(requested);
    });

    socket.on('room:media-state', (rawPayload: unknown) => {
      if (!allowEvent('room:media-state', RATE_RULES.mediaState, 'room')) return;
      const parsed = roomMediaStateSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit('room:error', { error: 'Invalid media state payload.', code: 'INVALID_PAYLOAD' });
        return;
      }
      const code = parsed.data.code.toUpperCase();
      if (!joinedRooms.has(code)) return;
      const peersMap = roomPresence.get(code);
      if (!peersMap || !peersMap.has(socket.id)) return;
      const current = peersMap.get(socket.id)!;
      peersMap.set(socket.id, {
        ...current,
        micOn: parsed.data.micOn ?? current.micOn,
        camOn: parsed.data.camOn ?? current.camOn,
        screenSharing: parsed.data.screenSharing ?? current.screenSharing,
        handRaised: parsed.data.handRaised ?? current.handRaised,
      });
      io.to(`room:${code}`).emit('room:presence', { code, peers: getPresencePayload(code) });
    });

    socket.on('room:chat-typing', (rawPayload: unknown) => {
      if (!allowEvent('room:chat-typing', RATE_RULES.typing, 'room')) return;
      const parsed = roomTypingSchema.safeParse(rawPayload);
      if (!parsed.success) return;
      const code = parsed.data.code.toUpperCase();
      if (!joinedRooms.has(code)) return;
      socket.to(`room:${code}`).emit('room:chat-typing', {
        userId: user.id,
        userName: user.name,
        typing: parsed.data.typing,
      });
    });

    // Collaborative whiteboard live cursors & room joins (authorized & validated)
    socket.on('whiteboard:join', async (rawPayload: unknown) => {
      if (!allowEvent('whiteboard:join', RATE_RULES.boardJoin, 'board')) return;
      const parsed = whiteboardJoinSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit('whiteboard:error', { error: 'Invalid whiteboard ID.', code: 'INVALID_PAYLOAD' });
        return;
      }
      const { boardId } = parsed.data;
      try {
        const access = await canAccessWhiteboard(user, boardId);
        if (!access.board || !access.canAccess) {
          socket.emit('whiteboard:error', {
            error: 'Not authorized to access this whiteboard.',
            code: 'FORBIDDEN',
          });
          return;
        }
        socket.join(`board:${boardId}`);
        joinedBoards.add(boardId);
      } catch {
        socket.emit('whiteboard:error', { error: 'Unable to verify whiteboard access.', code: 'SERVER_ERROR' });
      }
    });

    socket.on('whiteboard:leave', (rawPayload: unknown) => {
      const parsed = whiteboardJoinSchema.safeParse(rawPayload);
      if (!parsed.success) return;
      const { boardId } = parsed.data;
      socket.leave(`board:${boardId}`);
      joinedBoards.delete(boardId);
    });

    socket.on('whiteboard:cursor', (rawPayload: unknown) => {
      if (!allowEvent('whiteboard:cursor', RATE_RULES.boardCursor, 'board')) return;
      const parsed = whiteboardCursorSchema.safeParse(rawPayload);
      if (!parsed.success) return;
      const { boardId, x, y, color } = parsed.data;
      if (!joinedBoards.has(boardId)) return;
      socket.to(`board:${boardId}`).emit('whiteboard:cursor', {
        socketId: socket.id,
        userId: user.id,
        userName: user.name,
        x,
        y,
        color: color || '#CFFF74',
      });
    });

    socket.on('disconnect', async () => {
      limiter.clearPrefix(`${socket.id}:`);
      for (const code of joinedRooms) {
        const peersMap = roomPresence.get(code);
        if (peersMap) {
          peersMap.delete(socket.id);
          if (peersMap.size === 0) {
            roomPresence.delete(code);
          } else {
            io.to(`room:${code}`).emit('room:peer-left', { socketId: socket.id, userId: user.id });
          }
        }
        await reconcileRoomLifecycle(code);
      }
    });
  });

  app.use('/api', apiLimiter, createApiRouter(io, roomLifecycle));

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    logEvent('info', 'server.started', { port: PORT, env: isProduction ? 'production' : 'development' });
    setTimeout(() => {
      seedDemoPeers().catch(() => {});
      recoverInterruptedAiJobs().catch((err) => {
        logEvent('error', 'ai.recovery_failed', { error: err instanceof Error ? err.message : 'err' });
      });
    }, 500);
  });

  const gracefulShutdown = (signal: string) => {
    logEvent('info', 'server.shutdown', { signal });
    io.close();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('Failed to start Meetup server:', err);
  process.exit(1);
});
