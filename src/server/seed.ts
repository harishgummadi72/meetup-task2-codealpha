import fs from 'node:fs';
import { eq } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../db/index.ts';
import {
  abuseReports,
  aiMeetingNotes,
  chatMessages,
  meetingActionItems,
  meetingParticipants,
  meetings,
  meetingTranscripts,
  notifications,
  sharedFiles,
  transcriptSegments,
  transcriptSpeakers,
  transcriptionConsents,
  users,
  whiteboardOperations,
  whiteboards,
} from '../db/schema.ts';
import { ensureUploadRoot, resolveSafeUploadPath } from './security.ts';

export const DEMO_AVATARS = {
  maya: '/src/assets/images/avatar_maya_lin_1798606645160.jpg',
  daniel: '/src/assets/images/avatar_daniel_okafor_1798606645951.jpg',
  priya: '/src/assets/images/avatar_priya_sharma_1798606647025.jpg',
  lucas: '/src/assets/images/avatar_lucas_meyer_1798606647162.jpg',
};

export async function seedDemoPeers(): Promise<void> {
  const peers = [
    {
      uid: 'demo-peer-daniel',
      email: 'daniel.okafor@meetup.demo',
      name: 'Daniel Okafor',
      title: 'Staff Infrastructure Engineer',
      department: 'Platform',
      avatarUrl: DEMO_AVATARS.daniel,
      role: 'host',
    },
    {
      uid: 'demo-peer-priya',
      email: 'priya.sharma@meetup.demo',
      name: 'Priya Sharma',
      title: 'Principal Design Architect',
      department: 'Design Systems',
      avatarUrl: DEMO_AVATARS.priya,
      role: 'host',
    },
    {
      uid: 'demo-peer-lucas',
      email: 'lucas.meyer@meetup.demo',
      name: 'Lucas Meyer',
      title: 'Operations Lead',
      department: 'Operations',
      avatarUrl: DEMO_AVATARS.lucas,
      role: 'user',
    },
  ];

  for (const peer of peers) {
    await db
      .insert(users)
      .values({
        ...peer,
        authProvider: 'demo',
        emailVerified: true,
        status: 'active',
      })
      .onConflictDoNothing();
  }
}

export async function ensureDemoWorkspaceData(hostUserId: string, hostName: string, hostEmail: string): Promise<void> {
  const existing = await db
    .select({ id: meetings.id })
    .from(meetings)
    .where(eq(meetings.hostId, hostUserId))
    .limit(1);

  if (existing.length > 0) return;

  await seedDemoPeers();

  const now = Date.now();
  const hour = 3600 * 1000;
  const day = 24 * hour;

  const [m1] = await db
    .insert(meetings)
    .values({
      code: 'Q4R-8421-DSK',
      title: 'Q1 Product Architecture & Design Sync',
      description: 'Reviewing real-time media topology, collaborative whiteboard UX, and AI consent flow.',
      hostId: hostUserId,
      scheduledAt: new Date(now + 2 * hour),
      durationMinutes: 45,
      status: 'scheduled',
      transcriptionEnabled: true,
      isDemo: true,
    })
    .onConflictDoNothing()
    .returning();

  const [m2] = await db
    .insert(meetings)
    .values({
      code: 'OPS-5190-PLN',
      title: 'Customer Onboarding & Security Review',
      description: 'Transport encryption disclosure, signed download links, and enterprise rollout timeline.',
      hostId: hostUserId,
      scheduledAt: new Date(now + day),
      durationMinutes: 60,
      status: 'scheduled',
      transcriptionEnabled: true,
      isDemo: true,
    })
    .onConflictDoNothing()
    .returning();

  const [m3] = await db
    .insert(meetings)
    .values({
      code: 'DES-3074-SPR',
      title: 'Meetup Brand & Interface Critique',
      description: 'Finalized warm lime and olive ink palette, dark surface hierarchy, and mobile navigation.',
      hostId: hostUserId,
      scheduledAt: new Date(now - day),
      durationMinutes: 50,
      status: 'ended',
      transcriptionEnabled: true,
      startedAt: new Date(now - day),
      endedAt: new Date(now - day + 50 * 60 * 1000),
      isDemo: true,
    })
    .onConflictDoNothing()
    .returning();

  // If conflict prevented creation (e.g., second demo login), generate unique code suffix
  if (!m1 || !m3) return;

  await db.insert(meetingParticipants).values([
    { meetingId: m1.id, userId: hostUserId, displayName: hostName, email: hostEmail, role: 'host', status: 'invited' },
    { meetingId: m1.id, displayName: 'Daniel Okafor', email: 'daniel.okafor@meetup.demo', role: 'cohost', status: 'invited' },
    { meetingId: m1.id, displayName: 'Priya Sharma', email: 'priya.sharma@meetup.demo', role: 'participant', status: 'invited' },
    { meetingId: m3.id, userId: hostUserId, displayName: hostName, email: hostEmail, role: 'host', status: 'left' },
    { meetingId: m3.id, displayName: 'Priya Sharma', email: 'priya.sharma@meetup.demo', role: 'participant', status: 'left' },
    { meetingId: m3.id, displayName: 'Daniel Okafor', email: 'daniel.okafor@meetup.demo', role: 'participant', status: 'left' },
    { meetingId: m3.id, displayName: 'Lucas Meyer', email: 'lucas.meyer@meetup.demo', role: 'participant', status: 'left' },
  ]);

  if (m2) {
    await db.insert(meetingParticipants).values([
      { meetingId: m2.id, userId: hostUserId, displayName: hostName, email: hostEmail, role: 'host', status: 'invited' },
      { meetingId: m2.id, displayName: 'Lucas Meyer', email: 'lucas.meyer@meetup.demo', role: 'participant', status: 'invited' },
    ]);
  }

  await db.insert(chatMessages).values([
    {
      meetingId: m1.id,
      senderName: 'Priya Sharma',
      body: 'Uploaded the latest layout specs before we start.',
      kind: 'text',
    },
    {
      meetingId: m1.id,
      senderName: 'Daniel Okafor',
      body: 'STUN signaling is wired over Socket.IO. Ready to walk through LiveKit adapter hooks.',
      kind: 'text',
    },
  ]);

  await db.insert(transcriptionConsents).values([
    { meetingId: m3.id, userId: hostUserId, participantName: hostName, consented: true },
    { meetingId: m3.id, participantName: 'Priya Sharma', consented: true },
    { meetingId: m3.id, participantName: 'Daniel Okafor', consented: true },
  ]);

  const [transcript] = await db
    .insert(meetingTranscripts)
    .values({
      meetingId: m3.id,
      status: 'ready',
      startedAt: new Date(now - day),
      endedAt: new Date(now - day + 50 * 60 * 1000),
    })
    .returning();

  const [spkMaya, spkPriya, spkDaniel] = await db
    .insert(transcriptSpeakers)
    .values([
      { transcriptId: transcript.id, label: 'Speaker 1', displayName: hostName, userId: hostUserId, confidence: 'verified', color: '#CFFF74' },
      { transcriptId: transcript.id, label: 'Speaker 2', displayName: 'Priya Sharma', confidence: 'verified', color: '#A5AD98' },
      { transcriptId: transcript.id, label: 'Speaker 3', displayName: 'Daniel Okafor', confidence: 'inferred', color: '#7DD3FC' },
    ])
    .returning();

  await db.insert(transcriptSegments).values([
    {
      transcriptId: transcript.id,
      speakerId: spkMaya.id,
      speakerLabel: hostName,
      timestampMs: 12000,
      text: 'Let us confirm the visual identity for Meetup. We are anchoring around Warm Lime #CFFF74 and Olive Ink #2F3A1D on deep olive-charcoal surfaces.',
    },
    {
      transcriptId: transcript.id,
      speakerId: spkPriya.id,
      speakerLabel: 'Priya Sharma',
      timestampMs: 58000,
      text: 'Agreed. Keeping metadata unboxed with subtle typographic separators gives the AI notes workspace far better legibility than dense card badges.',
    },
    {
      transcriptId: transcript.id,
      speakerId: spkDaniel.id,
      speakerLabel: 'Daniel Okafor',
      timestampMs: 112000,
      text: 'For security documentation, we will explicitly state that WebRTC uses DTLS-SRTP transport encryption, and reserve end-to-end encryption messaging until frame-level E2EE keys are deployed.',
    },
    {
      transcriptId: transcript.id,
      speakerId: spkMaya.id,
      speakerLabel: hostName,
      timestampMs: 165000,
      text: 'Great decision. Can we target next Tuesday for finishing the LiveKit SFU deployment checklist? Lucas will verify exact regional TURN capacity.',
    },
    {
      transcriptId: transcript.id,
      speakerId: spkPriya.id,
      speakerLabel: 'Priya Sharma',
      timestampMs: 218000,
      text: 'Pending question: should external guests be allowed to export AI meeting notes as PDF before host approval? My vote is host approval first.',
    },
  ]);

  const [note] = await db
    .insert(aiMeetingNotes)
    .values({
      meetingId: m3.id,
      executiveSummary:
        'The team finalized Meetup’s organic-dark visual design language (#CFFF74 warm lime on #151A11 deep surfaces), aligned on transparent encryption documentation distinguishing DTLS-SRTP transport encryption from end-to-end encryption, and agreed that host approval should precede sharing AI-generated notes.',
      discussionPoints: [
        'Confirmed Warm Lime (#CFFF74) and Olive Ink (#2F3A1D) as primary brand pair across dashboard, meeting room, and AI notes workspace.',
        'Eliminated nested pill badges in favor of clean typographic metadata separators for scannability.',
        'Defined clear security language separating WebRTC DTLS-SRTP transport security from true end-to-end encryption.',
        'Reviewed consent-first audio transcription workflow before running Gemini summarization.',
      ],
      decisions: [
        { text: 'Ship Meetup with deep olive-charcoal dark surfaces and Warm Lime accents.', uncertain: false, owner: 'Priya Sharma' },
        { text: 'Require explicit participant consent before capturing audio for transcription.', uncertain: false, owner: hostName },
        { text: 'Gate PDF distribution of AI notes behind host approval (awaiting final guest-access signoff).', uncertain: true, owner: 'Priya Sharma' },
      ],
      pendingQuestions: [
        'Which TURN server region provides the lowest median latency for Asia-Pacific and EU teams?',
        'Should guest participants receive read-only note links or downloadable PDF attachments only?',
      ],
      followUps: [
        'Lucas Meyer to verify regional TURN capacity before finalizing infrastructure rollout.',
        'Daniel Okafor to document LiveKit SFU integration boundaries in Settings.',
      ],
      uncertainFlags: [
        'Exact rollout date ("next Tuesday") requires calendar confirmation.',
        'Guest PDF export policy pending final product signoff.',
      ],
      status: 'approved',
      modelUsed: 'gemini-helium',
      approvedAt: new Date(now - day + 70 * 60 * 1000),
      approvedBy: hostUserId,
    })
    .returning();

  await db.insert(meetingActionItems).values([
    {
      noteId: note.id,
      meetingId: m3.id,
      title: 'Publish transparent DTLS-SRTP vs E2EE documentation in Settings',
      assigneeName: 'Daniel Okafor',
      dueDate: '2027-01-03',
      uncertainDeadline: false,
      priority: 'high',
      status: 'in_progress',
    },
    {
      noteId: note.id,
      meetingId: m3.id,
      title: 'Verify regional TURN server capacity for LiveKit rollout',
      assigneeName: 'Lucas Meyer',
      dueDate: 'Next Tuesday (confirm)',
      uncertainDeadline: true,
      priority: 'medium',
      status: 'open',
    },
    {
      noteId: note.id,
      meetingId: m3.id,
      title: 'Finalize printable PDF stylesheet for approved AI meeting reports',
      assigneeName: 'Priya Sharma',
      dueDate: '2027-01-02',
      uncertainDeadline: false,
      priority: 'medium',
      status: 'done',
    },
  ]);

  // Seed a collaborative whiteboard with persisted ops
  const [board] = await db
    .insert(whiteboards)
    .values({
      meetingId: m1.id,
      ownerId: hostUserId,
      title: 'Real-Time Media & AI Notes Architecture',
      description: 'Shared diagram mapping WebRTC, Socket.IO signaling, PostgreSQL persistence, and Gemini summarization.',
      isDemo: true,
    })
    .returning();

  const initialOps = [
    {
      opId: `seed-${uuidv4()}`,
      type: 'create',
      payload: { id: 'node-1', kind: 'rect', color: '#CFFF74', size: 2, x: 70, y: 110, x2: 330, y2: 205, fill: '#202719', author: hostName },
    },
    {
      opId: `seed-${uuidv4()}`,
      type: 'create',
      payload: { id: 'lbl-1', kind: 'text', color: '#F5F6EF', size: 16, x: 102, y: 162, text: 'Meetup Client (WebRTC)', author: hostName },
    },
    {
      opId: `seed-${uuidv4()}`,
      type: 'create',
      payload: { id: 'node-2', kind: 'rect', color: '#A5AD98', size: 2, x: 420, y: 110, x2: 685, y2: 205, fill: '#202719', author: 'Daniel Okafor' },
    },
    {
      opId: `seed-${uuidv4()}`,
      type: 'create',
      payload: { id: 'lbl-2', kind: 'text', color: '#F5F6EF', size: 16, x: 454, y: 162, text: 'Express + Socket.IO Hub', author: 'Daniel Okafor' },
    },
    {
      opId: `seed-${uuidv4()}`,
      type: 'create',
      payload: { id: 'arr-1', kind: 'arrow', color: '#CFFF74', size: 2, x: 332, y: 158, x2: 418, y2: 158, author: 'Daniel Okafor' },
    },
    {
      opId: `seed-${uuidv4()}`,
      type: 'create',
      payload: { id: 'sticky-1', kind: 'sticky', color: '#2F3A1D', size: 1, x: 130, y: 270, x2: 350, y2: 385, fill: '#CFFF74', text: 'Consent check required\nbefore audio capture\nstarts', author: 'Priya Sharma' },
    },
    {
      opId: `seed-${uuidv4()}`,
      type: 'create',
      payload: { id: 'sticky-2', kind: 'sticky', color: '#F5F6EF', size: 1, x: 430, y: 270, x2: 660, y2: 385, fill: '#293221', text: 'Gemini AI Notes:\n• Flag uncertain dates\n• Host approval gate', author: hostName },
    },
  ];

  await db.insert(whiteboardOperations).values(
    initialOps.map((op) => ({
      whiteboardId: board.id,
      opId: op.opId,
      userId: hostUserId,
      userName: String((op.payload as { author?: string }).author || hostName),
      type: op.type,
      payload: op.payload,
    })),
  );

  // Seed real downloadable files in isolated private storage
  ensureUploadRoot();
  const sampleFiles = [
    {
      originalName: 'Meetup_Architecture_Brief.md',
      mimeType: 'text/markdown',
      content: `# Meetup Platform Architecture Brief\n\n## Transport Security\n- Media paths use WebRTC DTLS-SRTP encryption between participants.\n- Application signaling and presence run over Socket.IO.\n- LiveKit SFU integration boundaries are configured via environment variables.\n\n## AI Meeting Assistant\n1. Explicit participant consent is recorded before capture.\n2. Audio segments are transcribed via Gemini 3.5 Transcribe.\n3. Structured reports are generated with uncertain items marked for host review.\n`,
    },
    {
      originalName: 'Q1_Design_Checklist.txt',
      mimeType: 'text/plain',
      content: `Meetup Design Checklist\n-----------------------\n[x] Warm Lime #CFFF74 primary accent on #151A11 deep surface\n[x] Olive Ink #2F3A1D text contrast on lime controls\n[x] Tabular numerals for timestamps and durations\n[ ] Finalize regional TURN server latency benchmarks\n[ ] Guest PDF download approval toggle\n`,
    },
  ];

  for (const f of sampleFiles) {
    const storedName = `seed-${uuidv4()}-${f.originalName}`;
    const targetPath = resolveSafeUploadPath(storedName);
    const buffer = Buffer.from(f.content, 'utf8');
    fs.writeFileSync(targetPath, buffer);
    await db.insert(sharedFiles).values({
      meetingId: m1.id,
      ownerId: hostUserId,
      originalName: f.originalName,
      storedName,
      mimeType: f.mimeType,
      sizeBytes: buffer.byteLength,
      visibility: 'team',
      storageBackend: 'local',
      isDemo: true,
    });
  }

  await db.insert(notifications).values([
    {
      userId: hostUserId,
      kind: 'note_shared',
      title: 'AI meeting notes ready for review',
      body: 'Meetup Brand & Interface Critique notes were generated with 2 items flagged for review.',
      linkPath: `/notes/${m3.id}`,
      read: false,
    },
    {
      userId: hostUserId,
      kind: 'meeting',
      title: 'Upcoming: Q1 Product Architecture & Design Sync',
      body: 'Scheduled in 2 hours with Daniel Okafor and Priya Sharma.',
      linkPath: `/meeting/${m1.code}`,
      read: false,
    },
    {
      userId: hostUserId,
      kind: 'file',
      title: 'New file attached to Q1 Sync',
      body: 'Meetup_Architecture_Brief.md is ready to preview.',
      linkPath: '/files',
      read: true,
    },
  ]);

  const existingReports = await db.select({ id: abuseReports.id }).from(abuseReports).limit(1);
  if (existingReports.length === 0) {
    await db.insert(abuseReports).values({
      reporterId: hostUserId,
      reporterEmail: hostEmail,
      targetType: 'meeting',
      targetId: m3.code,
      reason: 'Sample review item',
      details: 'Demo moderation ticket showing the administrator review workflow.',
      status: 'open',
    });
  }
}
