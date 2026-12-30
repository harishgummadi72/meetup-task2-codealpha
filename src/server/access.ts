import { and, asc, eq, or } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  aiMeetingNotes,
  meetingParticipants,
  meetings,
  noteShares,
  sharedFiles,
  whiteboards,
  workspaceMembers,
  workspaces,
} from '../db/schema.ts';
import { sanitizeSlug } from '../utils/aiPolicy.ts';
import { normalizeMeetingCode } from '../utils/meetupLogic.ts';
import type { RoomRole } from '../utils/meetingRoomLogic.ts';
import type { AppUser } from './auth.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'guest';

export interface WorkspaceSummary {
  id: string;
  slug: string;
  name: string;
  plan: string;
  retentionDays: number;
  transcriptRetentionDays: number;
  role: WorkspaceRole;
  ownerId: string;
}

export async function getUserWorkspaces(userId: string): Promise<WorkspaceSummary[]> {
  const rows = await db
    .select({
      id: workspaces.id,
      slug: workspaces.slug,
      name: workspaces.name,
      plan: workspaces.plan,
      retentionDays: workspaces.retentionDays,
      transcriptRetentionDays: workspaces.transcriptRetentionDays,
      role: workspaceMembers.role,
      ownerId: workspaces.ownerId,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(and(eq(workspaceMembers.userId, userId), eq(workspaceMembers.status, 'active')))
    .orderBy(asc(workspaces.createdAt));

  return rows.map((r) => ({
    ...r,
    role: (r.role as WorkspaceRole) || 'member',
  }));
}

export async function ensureUserWorkspace(user: AppUser): Promise<WorkspaceSummary> {
  const existing = await getUserWorkspaces(user.id);
  if (existing.length > 0) return existing[0];

  // Demo users share the isolated Meetup Demo Workspace if present
  if (user.authProvider === 'demo' || user.email.endsWith('@meetup.demo')) {
    const [demoWs] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.slug, 'meetup-demo-workspace'))
      .limit(1);
    if (demoWs) {
      await db
        .insert(workspaceMembers)
        .values({
          workspaceId: demoWs.id,
          userId: user.id,
          role: user.role === 'admin' ? 'admin' : 'member',
          status: 'active',
        })
        .onConflictDoNothing();
      return {
        id: demoWs.id,
        slug: demoWs.slug,
        name: demoWs.name,
        plan: demoWs.plan,
        retentionDays: demoWs.retentionDays,
        transcriptRetentionDays: demoWs.transcriptRetentionDays,
        role: user.role === 'admin' ? 'admin' : 'member',
        ownerId: demoWs.ownerId,
      };
    }
  }

  return db.transaction(async (tx) => {
    const baseSlug = sanitizeSlug(`${user.name.split(/\s+/)[0] || 'team'}-ws-${user.id.slice(0, 6)}`);
    const [ws] = await tx
      .insert(workspaces)
      .values({
        slug: baseSlug,
        name: `${user.name.split(/\s+/)[0] || 'My'}'s Workspace`,
        ownerId: user.id,
        plan: 'free',
        retentionDays: 90,
        transcriptRetentionDays: 90,
      })
      .returning();
    await tx
      .insert(workspaceMembers)
      .values({
        workspaceId: ws.id,
        userId: user.id,
        role: 'owner',
        status: 'active',
      })
      .onConflictDoNothing();
    return {
      id: ws.id,
      slug: ws.slug,
      name: ws.name,
      plan: ws.plan,
      retentionDays: ws.retentionDays,
      transcriptRetentionDays: ws.transcriptRetentionDays,
      role: 'owner' as WorkspaceRole,
      ownerId: ws.ownerId,
    };
  });
}

export async function getWorkspaceMembership(
  user: AppUser,
  workspaceId: string | null | undefined,
): Promise<{ workspace: typeof workspaces.$inferSelect | null; role: WorkspaceRole | null; canAccess: boolean; canManage: boolean }> {
  if (!workspaceId || !isUuid(workspaceId)) {
    return { workspace: null, role: null, canAccess: false, canManage: false };
  }
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!ws) {
    return { workspace: null, role: null, canAccess: false, canManage: false };
  }
  if (user.role === 'admin' || ws.ownerId === user.id) {
    return {
      workspace: ws,
      role: ws.ownerId === user.id ? 'owner' : 'admin',
      canAccess: true,
      canManage: true,
    };
  }
  const [member] = await db
    .select({ role: workspaceMembers.role, status: workspaceMembers.status })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, user.id),
        eq(workspaceMembers.status, 'active'),
      ),
    )
    .limit(1);
  if (!member) {
    return { workspace: ws, role: null, canAccess: false, canManage: false };
  }
  const role = member.role as WorkspaceRole;
  return {
    workspace: ws,
    role,
    canAccess: true,
    canManage: role === 'owner' || role === 'admin',
  };
}

export interface MeetingAccessResult {
  meeting: typeof meetings.$inferSelect | null;
  isHost: boolean;
  isCohost: boolean;
  canModerate: boolean;
  isParticipant: boolean;
  canAccess: boolean;
  role: RoomRole | null;
}

export async function getMeetingAccess(user: AppUser, codeOrId: string): Promise<MeetingAccessResult> {
  const key = codeOrId.trim();
  if (!key) {
    return {
      meeting: null,
      isHost: false,
      isCohost: false,
      canModerate: false,
      isParticipant: false,
      canAccess: false,
      role: null,
    };
  }
  const normalized = normalizeMeetingCode(key);
  const rows = await db
    .select()
    .from(meetings)
    .where(isUuid(key) ? eq(meetings.id, key) : eq(meetings.code, normalized))
    .limit(1);

  const meeting = rows[0] ?? null;
  if (!meeting) {
    return {
      meeting: null,
      isHost: false,
      isCohost: false,
      canModerate: false,
      isParticipant: false,
      canAccess: false,
      role: null,
    };
  }

  const isHost = meeting.hostId === user.id || user.role === 'admin';
  if (isHost) {
    return {
      meeting,
      isHost: true,
      isCohost: false,
      canModerate: true,
      isParticipant: true,
      canAccess: true,
      role: 'host',
    };
  }

  // Explicit meeting membership (e.g. invited participant or cohost)
  const pRows = await db
    .select({ id: meetingParticipants.id, role: meetingParticipants.role })
    .from(meetingParticipants)
    .where(
      and(
        eq(meetingParticipants.meetingId, meeting.id),
        or(eq(meetingParticipants.userId, user.id), eq(meetingParticipants.email, user.email.toLowerCase())),
      ),
    )
    .limit(1);

  const participant = pRows[0];
  if (participant) {
    const isCohost = participant.role === 'cohost';
    return {
      meeting,
      isHost: false,
      isCohost,
      canModerate: isCohost,
      isParticipant: true,
      canAccess: true,
      role: isCohost ? 'cohost' : 'participant',
    };
  }

  // Workspace admin can manage meetings inside their own workspace
  if (meeting.workspaceId) {
    const wsAccess = await getWorkspaceMembership(user, meeting.workspaceId);
    if (wsAccess.canManage) {
      return {
        meeting,
        isHost: false,
        isCohost: true,
        canModerate: true,
        isParticipant: false,
        canAccess: true,
        role: 'cohost',
      };
    }
  }

  return {
    meeting,
    isHost: false,
    isCohost: false,
    canModerate: false,
    isParticipant: false,
    canAccess: false,
    role: null,
  };
}

export async function canAccessWhiteboard(user: AppUser, boardId: string) {
  if (!isUuid(boardId)) {
    return { board: null, canAccess: false };
  }
  const rows = await db.select().from(whiteboards).where(eq(whiteboards.id, boardId)).limit(1);
  const board = rows[0] ?? null;
  if (!board) {
    return { board: null, canAccess: false };
  }
  if (board.ownerId === user.id || user.role === 'admin') {
    return { board, canAccess: true };
  }
  if (board.meetingId) {
    const access = await getMeetingAccess(user, board.meetingId);
    if (access.canAccess) return { board, canAccess: true };
  }
  if (board.workspaceId) {
    const wsAccess = await getWorkspaceMembership(user, board.workspaceId);
    if (wsAccess.canAccess) return { board, canAccess: true };
  }
  return { board, canAccess: false };
}

export async function canAccessNote(user: AppUser, noteId: string) {
  if (!isUuid(noteId)) {
    return { note: null, meeting: null, isHost: false, canAccess: false };
  }
  const noteRows = await db.select().from(aiMeetingNotes).where(eq(aiMeetingNotes.id, noteId)).limit(1);
  const note = noteRows[0] ?? null;
  if (!note) {
    return { note: null, meeting: null, isHost: false, canAccess: false };
  }

  const mAccess = await getMeetingAccess(user, note.meetingId);
  if (mAccess.canAccess) {
    return { note, meeting: mAccess.meeting, isHost: mAccess.isHost, canAccess: true };
  }

  const shareRows = await db
    .select({ id: noteShares.id })
    .from(noteShares)
    .where(
      and(
        eq(noteShares.noteId, note.id),
        or(eq(noteShares.sharedWithUserId, user.id), eq(noteShares.sharedWithEmail, user.email.toLowerCase())),
      ),
    )
    .limit(1);

  return { note, meeting: mAccess.meeting, isHost: false, canAccess: shareRows.length > 0 };
}

/**
 * Workspace-scoped file authorization:
 * - Owner and global admin always allowed
 * - 'team' visibility grants access strictly to members of the SAME workspace
 * - 'meeting' visibility grants access to meeting participants
 * - 'private' grants access strictly to owner/admin
 */
export async function canAccessFile(user: AppUser, file: typeof sharedFiles.$inferSelect): Promise<boolean> {
  if (file.ownerId === user.id || user.role === 'admin') return true;
  if (file.visibility === 'team') {
    if (!file.workspaceId) return false;
    const wsAccess = await getWorkspaceMembership(user, file.workspaceId);
    return wsAccess.canAccess;
  }
  if (file.visibility === 'meeting' && file.meetingId) {
    const access = await getMeetingAccess(user, file.meetingId);
    return access.canAccess;
  }
  return false;
}
