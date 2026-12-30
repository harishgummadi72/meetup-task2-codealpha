import 'dotenv/config';
import { eq, isNull, asc } from 'drizzle-orm';
import { db } from './index.ts';
import {
  aiMeetingNotes,
  aiNoteVersions,
  meetingActionItems,
  meetings,
  schemaMigrations,
  sharedFiles,
  transcriptSegments,
  transcriptSpeakers,
  users,
  whiteboardOperations,
  whiteboards,
  workspaceMembers,
  workspaces,
} from './schema.ts';
import { sanitizeSlug } from '../utils/aiPolicy.ts';

async function main() {
  // 1. Record schema migration version idempotently
  await db
    .insert(schemaMigrations)
    .values({ version: '0002', name: 'workspaces_ai_jobs_snapshots' })
    .onConflictDoNothing();

  // 2. Ensure every existing user belongs to a workspace (demo users share one Demo Workspace)
  const allUsers = await db.select().from(users).orderBy(asc(users.createdAt));
  const demoUsers = allUsers.filter((u) => u.authProvider === 'demo' || u.email.endsWith('@meetup.demo'));
  const regularUsers = allUsers.filter((u) => !demoUsers.includes(u));

  const userDefaultWorkspace = new Map<string, string>();

  if (demoUsers.length > 0) {
    const owner = demoUsers.find((u) => u.role === 'admin') || demoUsers[0];
    let [demoWs] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.slug, 'meetup-demo-workspace'))
      .limit(1);

    if (!demoWs) {
      [demoWs] = await db
        .insert(workspaces)
        .values({
          slug: 'meetup-demo-workspace',
          name: 'Meetup Demo Workspace',
          ownerId: owner.id,
          plan: 'team',
          retentionDays: 90,
          transcriptRetentionDays: 90,
        })
        .returning();
    }

    for (const u of demoUsers) {
      await db
        .insert(workspaceMembers)
        .values({
          workspaceId: demoWs.id,
          userId: u.id,
          role: u.id === owner.id ? 'owner' : u.role === 'admin' ? 'admin' : 'member',
          status: 'active',
        })
        .onConflictDoNothing();
      userDefaultWorkspace.set(u.id, demoWs.id);
    }
  }

  for (const u of regularUsers) {
    const existingMembership = await db
      .select()
      .from(workspaceMembers)
      .where(eq(workspaceMembers.userId, u.id))
      .limit(1);

    if (existingMembership[0]) {
      userDefaultWorkspace.set(u.id, existingMembership[0].workspaceId);
      continue;
    }

    const baseSlug = sanitizeSlug(`${u.name.split(/\s+/)[0] || 'team'}-workspace-${u.id.slice(0, 6)}`);
    const [ws] = await db
      .insert(workspaces)
      .values({
        slug: baseSlug,
        name: `${u.name.split(/\s+/)[0] || 'My'}'s Workspace`,
        ownerId: u.id,
        plan: 'free',
        retentionDays: 90,
        transcriptRetentionDays: 90,
      })
      .returning();

    await db
      .insert(workspaceMembers)
      .values({
        workspaceId: ws.id,
        userId: u.id,
        role: 'owner',
        status: 'active',
      })
      .onConflictDoNothing();
    userDefaultWorkspace.set(u.id, ws.id);
  }

  // 3. Backfill workspaceId on meetings, shared_files, and whiteboards
  const nullMeetings = await db.select().from(meetings).where(isNull(meetings.workspaceId));
  for (const m of nullMeetings) {
    const wsId = userDefaultWorkspace.get(m.hostId);
    if (wsId) {
      await db.update(meetings).set({ workspaceId: wsId }).where(eq(meetings.id, m.id));
    }
  }

  const nullFiles = await db.select().from(sharedFiles).where(isNull(sharedFiles.workspaceId));
  for (const f of nullFiles) {
    const wsId = userDefaultWorkspace.get(f.ownerId);
    if (wsId) {
      await db.update(sharedFiles).set({ workspaceId: wsId }).where(eq(sharedFiles.id, f.id));
    }
  }

  const nullBoards = await db.select().from(whiteboards).where(isNull(whiteboards.workspaceId));
  for (const b of nullBoards) {
    const wsId = userDefaultWorkspace.get(b.ownerId);
    if (wsId) {
      await db.update(whiteboards).set({ workspaceId: wsId }).where(eq(whiteboards.id, b.id));
    }
  }

  // 4. Backfill sequential seq numbers on whiteboard_operations per board
  const allBoards = await db.select({ id: whiteboards.id }).from(whiteboards);
  for (const b of allBoards) {
    const ops = await db
      .select({ id: whiteboardOperations.id, seq: whiteboardOperations.seq })
      .from(whiteboardOperations)
      .where(eq(whiteboardOperations.whiteboardId, b.id))
      .orderBy(asc(whiteboardOperations.createdAt));
    for (let i = 0; i < ops.length; i++) {
      if (ops[i].seq !== i + 1) {
        await db
          .update(whiteboardOperations)
          .set({ seq: i + 1 })
          .where(eq(whiteboardOperations.id, ops[i].id));
      }
    }
  }

  // 5. Backfill speakerId references on transcript_segments
  const nullSpeakerSegs = await db
    .select()
    .from(transcriptSegments)
    .where(isNull(transcriptSegments.speakerId));
  for (const seg of nullSpeakerSegs) {
    const spks = await db
      .select()
      .from(transcriptSpeakers)
      .where(eq(transcriptSpeakers.transcriptId, seg.transcriptId));
    const matched = spks.find(
      (s) => s.displayName === seg.speakerLabel || s.label === seg.speakerLabel,
    );
    if (matched) {
      await db
        .update(transcriptSegments)
        .set({ speakerId: matched.id, confidence: matched.confidence })
        .where(eq(transcriptSegments.id, seg.id));
    }
  }

  // 6. Seed v1 snapshot in ai_note_versions for existing notes without version history
  const notes = await db.select().from(aiMeetingNotes);
  for (const n of notes) {
    const existingVer = await db
      .select({ id: aiNoteVersions.id })
      .from(aiNoteVersions)
      .where(eq(aiNoteVersions.noteId, n.id))
      .limit(1);
    if (!existingVer[0]) {
      const actions = await db
        .select()
        .from(meetingActionItems)
        .where(eq(meetingActionItems.noteId, n.id));
      await db
        .insert(aiNoteVersions)
        .values({
          noteId: n.id,
          versionNumber: n.currentVersion || 1,
          snapshotJson: {
            executiveSummary: n.executiveSummary,
            discussionPoints: n.discussionPoints,
            decisions: n.decisions,
            pendingQuestions: n.pendingQuestions,
            followUps: n.followUps,
            uncertainFlags: n.uncertainFlags,
            actionItems: actions,
          },
          changeReason: 'generated',
          modelUsed: n.modelUsed,
          createdBy: n.approvedBy,
        })
        .onConflictDoNothing();
    }
  }

  console.log('BACKFILL COMPLETE:', {
    users: allUsers.length,
    meetingsBackfilled: nullMeetings.length,
    filesBackfilled: nullFiles.length,
    boardsBackfilled: nullBoards.length,
    speakerSegsLinked: nullSpeakerSegs.length,
    notesVersioned: notes.length,
  });
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Backfill failed:', err);
    process.exit(1);
  });
