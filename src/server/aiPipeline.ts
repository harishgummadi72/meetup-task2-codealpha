import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Server as SocketIOServer } from 'socket.io';
import { db } from '../db/index.ts';
import {
  aiJobs,
  aiMeetingNotes,
  aiNoteVersions,
  consentEvents,
  meetingActionItems,
  meetingParticipants,
  meetings,
  meetingTranscripts,
  notifications,
  transcriptSegments,
  transcriptSpeakers,
  transcriptionConsents,
  users,
  whiteboardOperations,
  whiteboards,
  whiteboardSnapshots,
} from '../db/schema.ts';
import { ai, audioAi } from '../lib/gemini.ts';
import { sendMeetingNotesEmail } from './mailer.ts';
import {
  aiStructuredReportSchema,
  chunkTranscriptForSummarization,
  computeBackoffDelayMs,
  computeIdempotencyKey,
  computeRetentionPurgeDate,
  detectSilentWavBuffer,
  evaluateTranscriptionConsent,
  mergeUncertaintyFlags,
  parseDiarizedTranscript,
  shouldCompactWhiteboard,
  type ValidatedAiReport,
} from '../utils/aiPolicy.ts';
import { applyWhiteboardOps, type WhiteboardItem, type WhiteboardOp } from '../utils/meetupLogic.ts';
import { logEvent } from './logger.ts';

const WORKER_ID = `worker-${process.pid}`;
const SPEAKER_PALETTE = ['#CFFF74', '#7DD3FC', '#FBBF24', '#E879F9', '#A5AD98', '#FB923C'];

function extractInteractionText(interaction: unknown): string {
  if (!interaction || typeof interaction !== 'object') return '';
  const obj = interaction as {
    output_text?: unknown;
    outputs?: Array<{ text?: unknown; type?: unknown }>;
    steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
  };
  if (typeof obj.output_text === 'string' && obj.output_text.trim()) return obj.output_text.trim();
  if (Array.isArray(obj.outputs)) {
    const joined = obj.outputs
      .map((item) => (item && typeof item.text === 'string' ? item.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim();
    if (joined) return joined;
  }
  if (Array.isArray(obj.steps)) {
    const out: string[] = [];
    for (const step of obj.steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        for (const block of step.content) {
          if (block?.type === 'text' && typeof block.text === 'string') out.push(block.text);
        }
      }
    }
    return out.join('').trim();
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

function isTransientProviderError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err).toLowerCase();
  const status = (err as { status?: number })?.status;
  return (
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('high demand') ||
    msg.includes('unavailable') ||
    msg.includes('timeout') ||
    msg.includes('network')
  );
}

export async function recordConsentEvent(params: {
  meetingId: string;
  userId?: string | null;
  participantName: string;
  action: 'granted' | 'withdrawn' | 'transcription_started' | 'transcription_stopped' | 'retention_updated';
  policyVersion?: string;
  reason?: string;
}): Promise<typeof consentEvents.$inferSelect> {
  const [ev] = await db
    .insert(consentEvents)
    .values({
      meetingId: params.meetingId,
      userId: params.userId ?? null,
      participantName: params.participantName,
      action: params.action,
      policyVersion: params.policyVersion ?? 'v1',
      reason: params.reason ?? null,
    })
    .returning();
  return ev;
}

export async function checkMeetingConsentGate(meetingId: string): Promise<{
  allowed: boolean;
  reason?: string;
  policy: string;
  missingParticipants: string[];
  withdrawnParticipants: string[];
}> {
  const [meeting] = await db.select().from(meetings).where(eq(meetings.id, meetingId)).limit(1);
  if (!meeting) {
    return { allowed: false, reason: 'Meeting not found.', policy: 'host_or_all', missingParticipants: [], withdrawnParticipants: [] };
  }

  const [participants, consents] = await Promise.all([
    db.select().from(meetingParticipants).where(eq(meetingParticipants.meetingId, meetingId)),
    db.select().from(transcriptionConsents).where(eq(transcriptionConsents.meetingId, meetingId)),
  ]);

  const consentByUser = new Map<string, boolean>();
  for (const c of consents) {
    if (c.userId) consentByUser.set(c.userId, c.consented);
  }

  const hostConsented = Boolean(consentByUser.get(meeting.hostId));
  const activeStatuses = participants
    .filter((p) => p.status !== 'left' && p.userId)
    .map((p) => ({
      userId: p.userId,
      participantName: p.displayName,
      consented: Boolean(p.userId && consentByUser.get(p.userId)),
    }));

  const evaluation = evaluateTranscriptionConsent({
    policy: meeting.consentPolicy || 'host_or_all',
    transcriptionEnabled: meeting.transcriptionEnabled,
    hostConsented,
    activeParticipants: activeStatuses,
  });

  return {
    ...evaluation,
    policy: meeting.consentPolicy || 'host_or_all',
  };
}

export async function cancelPendingMeetingAiJobs(
  meetingId: string,
  reason: string,
  io?: SocketIOServer,
  roomCode?: string,
): Promise<number> {
  const updated = await db
    .update(aiJobs)
    .set({
      status: 'cancelled',
      errorMessage: reason,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(aiJobs.meetingId, meetingId),
        inArray(aiJobs.jobType, ['transcribe_audio', 'transcribe_chunk']),
        inArray(aiJobs.status, ['queued', 'running']),
      ),
    )
    .returning();

  if (io && roomCode && updated.length > 0) {
    for (const job of updated) {
      io.to(`room:${roomCode}`).emit('ai:job-updated', formatJobPublic(job));
    }
  }
  return updated.length;
}

export function formatJobPublic(job: typeof aiJobs.$inferSelect) {
  return {
    id: job.id,
    meetingId: job.meetingId,
    jobType: job.jobType,
    status: job.status,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    resultJson: job.resultJson,
    errorMessage: job.errorMessage,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export async function ensureTranscriptRecord(meetingId: string, retentionDays = 90) {
  const existing = await db
    .select()
    .from(meetingTranscripts)
    .where(eq(meetingTranscripts.meetingId, meetingId))
    .limit(1);
  if (existing[0]) return existing[0];

  const [created] = await db
    .insert(meetingTranscripts)
    .values({
      meetingId,
      status: 'idle',
      retentionDays,
      purgeAfter: computeRetentionPurgeDate(retentionDays),
      startedAt: new Date(),
    })
    .returning();
  return created;
}

export async function upsertSpeakerAndPersistSegments(params: {
  transcriptId: string;
  segments: Array<{
    speakerLabel: string;
    timestampMs: number;
    text: string;
    overlapWarning?: boolean;
    confidence?: 'verified' | 'inferred' | 'unassigned';
    isPartial?: boolean;
    sourceChunkId?: string | null;
  }>;
}) {
  if (params.segments.length === 0) return { speakers: [], segments: [] };

  const existingSpeakers = await db
    .select()
    .from(transcriptSpeakers)
    .where(eq(transcriptSpeakers.transcriptId, params.transcriptId));
  const speakerByLabel = new Map<string, typeof transcriptSpeakers.$inferSelect>();
  for (const s of existingSpeakers) {
    speakerByLabel.set(s.label, s);
    speakerByLabel.set(s.displayName, s);
  }

  const createdOrExisting: Array<typeof transcriptSpeakers.$inferSelect> = [...existingSpeakers];
  for (const seg of params.segments) {
    if (!speakerByLabel.has(seg.speakerLabel)) {
      const color = SPEAKER_PALETTE[createdOrExisting.length % SPEAKER_PALETTE.length];
      const isGeneric = /^speaker\s*\d+/i.test(seg.speakerLabel) || /unassigned|unknown/i.test(seg.speakerLabel);
      const [insertedSpk] = await db
        .insert(transcriptSpeakers)
        .values({
          transcriptId: params.transcriptId,
          label: seg.speakerLabel,
          displayName: seg.speakerLabel,
          confidence: seg.confidence || (isGeneric ? 'unassigned' : 'inferred'),
          color,
        })
        .onConflictDoNothing()
        .returning();

      if (insertedSpk) {
        speakerByLabel.set(insertedSpk.label, insertedSpk);
        createdOrExisting.push(insertedSpk);
      } else {
        const [refetched] = await db
          .select()
          .from(transcriptSpeakers)
          .where(
            and(
              eq(transcriptSpeakers.transcriptId, params.transcriptId),
              eq(transcriptSpeakers.label, seg.speakerLabel),
            ),
          )
          .limit(1);
        if (refetched) {
          speakerByLabel.set(refetched.label, refetched);
          createdOrExisting.push(refetched);
        }
      }
    }
  }

  const insertedSegments = await db
    .insert(transcriptSegments)
    .values(
      params.segments.map((seg) => {
        const spk = speakerByLabel.get(seg.speakerLabel);
        return {
          transcriptId: params.transcriptId,
          speakerId: spk?.id ?? null,
          speakerLabel: spk?.displayName || seg.speakerLabel,
          timestampMs: seg.timestampMs,
          text: seg.text,
          confidence: seg.confidence || spk?.confidence || 'unassigned',
          isPartial: Boolean(seg.isPartial),
          overlapWarning: Boolean(seg.overlapWarning),
          sourceChunkId: seg.sourceChunkId ?? null,
        };
      }),
    )
    .returning();

  return { speakers: createdOrExisting, segments: insertedSegments };
}

export async function createNoteVersionSnapshot(
  tx: Pick<typeof db, 'select' | 'insert'>,
  params: {
    note: typeof aiMeetingNotes.$inferSelect;
    actionItems: Array<typeof meetingActionItems.$inferSelect>;
    changeReason: string;
    createdBy: string | null;
    versionNumber: number;
  },
) {
  await tx
    .insert(aiNoteVersions)
    .values({
      noteId: params.note.id,
      versionNumber: params.versionNumber,
      snapshotJson: {
        executiveSummary: params.note.executiveSummary,
        discussionPoints: params.note.discussionPoints,
        decisions: params.note.decisions,
        pendingQuestions: params.note.pendingQuestions,
        followUps: params.note.followUps,
        uncertainFlags: params.note.uncertainFlags,
        status: params.note.status,
        actionItems: params.actionItems.map((a) => ({
          id: a.id,
          title: a.title,
          assigneeName: a.assigneeName,
          dueDate: a.dueDate,
          uncertainDeadline: a.uncertainDeadline,
          priority: a.priority,
          status: a.status,
        })),
      },
      changeReason: params.changeReason,
      modelUsed: params.note.modelUsed,
      createdBy: params.createdBy,
    })
    .onConflictDoNothing();
}

const REPORT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    executiveSummary: { type: 'string' },
    discussionPoints: { type: 'array', items: { type: 'string' } },
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          uncertain: { type: 'boolean' },
          owner: { type: 'string' },
        },
        required: ['text', 'uncertain'],
      },
    },
    actionItems: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          assigneeName: { type: 'string' },
          dueDate: { type: 'string' },
          uncertainDeadline: { type: 'boolean' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
        },
        required: ['title', 'assigneeName', 'uncertainDeadline', 'priority'],
      },
    },
    pendingQuestions: { type: 'array', items: { type: 'string' } },
    followUps: { type: 'array', items: { type: 'string' } },
    uncertainFlags: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'executiveSummary',
    'discussionPoints',
    'decisions',
    'actionItems',
    'pendingQuestions',
    'followUps',
    'uncertainFlags',
  ],
};

const SYSTEM_INSTRUCTION =
  'You are Meetup AI, a strict factual meeting intelligence analyst. Extract ONLY facts, decisions, commitments, owners, and deadlines explicitly stated in the transcript. NEVER invent names, facts, dates, or commitments. Keep generic speaker labels like "Speaker 1" as-is rather than guessing identities. Whenever a deadline, owner, or decision is ambiguous, implied, or conditional, set uncertain/uncertainDeadline=true and explain why in uncertainFlags.';

export async function runStructuredNotesGeneration(params: {
  meetingTitle: string;
  transcriptLines: string[];
  unassignedLabels: string[];
  overlapCount: number;
  forceModel?: string;
}): Promise<{ report: ValidatedAiReport; modelUsed: string; chunkCount: number }> {
  const chunks = chunkTranscriptForSummarization(params.transcriptLines, 18_000);
  if (chunks.length === 0) {
    throw new Error('EMPTY_TRANSCRIPT');
  }

  let modelUsed = params.forceModel || 'gemini-3.5-flash-lite';

  const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label}_TIMEOUT`)), ms);
      promise.then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });

  const invokeModel = async (promptText: string, activeModel: string) =>
    withTimeout(
      ai.interactions.create({
        model: activeModel,
        system_instruction: SYSTEM_INSTRUCTION,
        input: promptText,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: REPORT_JSON_SCHEMA,
        },
      }),
      25_000,
      'AI_NOTES',
    );

  const callWithFallback = async (promptText: string): Promise<string> => {
    try {
      const res = await invokeModel(promptText, modelUsed);
      return stripJsonCodeFences(extractInteractionText(res));
    } catch (err) {
      if (!params.forceModel && modelUsed === 'gemini-3.5-flash-lite' && isTransientProviderError(err)) {
        logEvent('warn', 'ai.model_fallback', { from: 'gemini-3.5-flash-lite', to: 'gemini-helium' });
        modelUsed = 'gemini-helium';
        const res = await invokeModel(promptText, modelUsed);
        return stripJsonCodeFences(extractInteractionText(res));
      }
      throw err;
    }
  };

  let finalRawJson: string;
  if (chunks.length === 1) {
    finalRawJson = await callWithFallback(
      `Meeting Title: ${params.meetingTitle}\n\nTranscript:\n${chunks[0]}`,
    );
  } else {
    // Long-meeting map-reduce summarization across chunks
    const partialDigests: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const partJson = await callWithFallback(
        `Meeting Title: ${params.meetingTitle} (Part ${i + 1} of ${chunks.length})\n\nExtract factual points, decisions, actions, questions, follow-ups, and uncertainties from this section:\n${chunks[i]}`,
      );
      partialDigests.push(`--- Part ${i + 1} ---\n${partJson}`);
    }
    finalRawJson = await callWithFallback(
      `Meeting Title: ${params.meetingTitle}\n\nCombine these chronological section digests into one coherent, de-duplicated meeting report without inventing any facts:\n${partialDigests.join('\n\n')}`,
    );
  }

  if (!finalRawJson) {
    throw new Error('EMPTY_AI_RESPONSE');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(finalRawJson);
  } catch {
    throw new Error('INVALID_AI_JSON');
  }

  const validated = aiStructuredReportSchema.safeParse(parsedJson);
  if (!validated.success) {
    throw new Error(`AI_SCHEMA_VALIDATION_FAILED: ${validated.error.issues[0]?.message || 'invalid output'}`);
  }

  const report = mergeUncertaintyFlags(
    validated.data,
    params.unassignedLabels,
    params.overlapCount,
  );

  return { report, modelUsed, chunkCount: chunks.length };
}

export async function runAudioTranscriptionWithGemini(params: {
  audioBuffer: Buffer;
  mimeType: string;
  offsetMs?: number;
}): Promise<{ rawText: string; segments: ReturnType<typeof parseDiarizedTranscript>; silent: boolean }> {
  if (detectSilentWavBuffer(params.audioBuffer)) {
    return { rawText: '', segments: [], silent: true };
  }

  const interaction = await audioAi.interactions.create({
    model: 'gemini-3.5-transcribe',
    input: [
      {
        type: 'audio',
        data: params.audioBuffer.toString('base64'),
        mime_type: params.mimeType,
      },
      {
        type: 'text',
        text: 'Transcribe this meeting audio accurately with timestamps (e.g. [00:12]) and generic speaker labels (Speaker 1, Speaker 2) whenever voices change. If speakers talk simultaneously, prefix that line with [OVERLAP]. Do not invent participant names. If the audio is silent or contains no speech, output exactly SILENT.',
      },
    ],
    store: false,
  });

  const rawText = extractInteractionText(interaction);
  if (!rawText || /^\[?(silent|silence|no speech)\]?\.?$/i.test(rawText.trim())) {
    return { rawText: '', segments: [], silent: true };
  }

  const segments = parseDiarizedTranscript(rawText, params.offsetMs ?? 0);
  return { rawText, segments, silent: segments.length === 0 };
}

export async function enqueueAiJob(params: {
  workspaceId?: string | null;
  meetingId: string;
  jobType: 'transcribe_audio' | 'transcribe_chunk' | 'generate_notes';
  idempotencyKey?: string;
  payloadJson?: Record<string, unknown>;
  createdBy?: string | null;
}): Promise<{ job: typeof aiJobs.$inferSelect; deduplicated: boolean }> {
  const key =
    params.idempotencyKey ||
    computeIdempotencyKey([params.jobType, params.meetingId, Date.now(), Math.random().toString(36).slice(2, 8)]);

  const existing = await db
    .select()
    .from(aiJobs)
    .where(eq(aiJobs.idempotencyKey, key))
    .limit(1);
  if (existing[0]) {
    return { job: existing[0], deduplicated: true };
  }

  const [created] = await db
    .insert(aiJobs)
    .values({
      workspaceId: params.workspaceId ?? null,
      meetingId: params.meetingId,
      jobType: params.jobType,
      idempotencyKey: key,
      status: 'queued',
      attempts: 0,
      maxAttempts: 3,
      payloadJson: params.payloadJson ?? {},
      createdBy: params.createdBy ?? null,
    })
    .onConflictDoNothing()
    .returning();

  if (!created) {
    const [raced] = await db
      .select()
      .from(aiJobs)
      .where(eq(aiJobs.idempotencyKey, key))
      .limit(1);
    return { job: raced, deduplicated: true };
  }

  return { job: created, deduplicated: false };
}

export interface HostDeliveryResult {
  hostUserId: string | null;
  hostEmail: string | null;
  inAppNotified: boolean;
  emailSent: boolean;
  emailStatus: 'sent' | 'not_configured' | 'failed';
}

export async function executeGenerateNotesJob(params: {
  jobId: string;
  io?: SocketIOServer;
  roomCode?: string;
}): Promise<{
  note: typeof aiMeetingNotes.$inferSelect;
  actionItems: Array<typeof meetingActionItems.$inferSelect>;
  modelUsed: string;
  chunkCount: number;
  hostDelivery: HostDeliveryResult;
}> {
  const [job] = await db.select().from(aiJobs).where(eq(aiJobs.id, params.jobId)).limit(1);
  if (!job) throw new Error('JOB_NOT_FOUND');
  if (job.status === 'cancelled') throw new Error('JOB_CANCELLED');

  // Lock job atomically
  const [locked] = await db
    .update(aiJobs)
    .set({
      status: 'running',
      attempts: sql`${aiJobs.attempts} + 1`,
      lockedBy: WORKER_ID,
      lockedAt: new Date(),
      startedAt: job.startedAt || new Date(),
      updatedAt: new Date(),
    })
    .where(eq(aiJobs.id, job.id))
    .returning();

  if (params.io && params.roomCode && locked) {
    params.io.to(`room:${params.roomCode}`).emit('ai:job-updated', formatJobPublic(locked));
  }

  try {
    const [meeting] = await db.select().from(meetings).where(eq(meetings.id, job.meetingId)).limit(1);
    if (!meeting) throw new Error('MEETING_NOT_FOUND');

    const [transcript] = await db
      .select()
      .from(meetingTranscripts)
      .where(eq(meetingTranscripts.meetingId, job.meetingId))
      .limit(1);
    if (!transcript) throw new Error('EMPTY_TRANSCRIPT');

    const [segments, speakers] = await Promise.all([
      db
        .select()
        .from(transcriptSegments)
        .where(eq(transcriptSegments.transcriptId, transcript.id))
        .orderBy(asc(transcriptSegments.timestampMs), asc(transcriptSegments.createdAt)),
      db.select().from(transcriptSpeakers).where(eq(transcriptSpeakers.transcriptId, transcript.id)),
    ]);

    if (segments.length === 0) throw new Error('EMPTY_TRANSCRIPT');

    const unassignedLabels = speakers
      .filter((s) => s.confidence === 'unassigned')
      .map((s) => s.displayName);
    const overlapCount = segments.filter((s) => s.overlapWarning).length;
    const lines = segments.map(
      (s) =>
        `[${Math.floor(s.timestampMs / 1000)}s] ${s.speakerLabel}${s.overlapWarning ? ' [OVERLAP]' : ''}: ${s.text}`,
    );

    const { report, modelUsed, chunkCount } = await runStructuredNotesGeneration({
      meetingTitle: meeting.title,
      transcriptLines: lines,
      unassignedLabels,
      overlapCount,
    });

    const { note, insertedActions } = await db.transaction(async (tx) => {
      const existingNoteRows = await tx
        .select()
        .from(aiMeetingNotes)
        .where(eq(aiMeetingNotes.meetingId, job.meetingId))
        .limit(1);
      const nextVersion = existingNoteRows[0] ? (existingNoteRows[0].currentVersion || 1) + 1 : 1;

      const [savedNote] = await tx
        .insert(aiMeetingNotes)
        .values({
          meetingId: job.meetingId,
          executiveSummary: report.executiveSummary,
          discussionPoints: report.discussionPoints,
          decisions: report.decisions,
          pendingQuestions: report.pendingQuestions,
          followUps: report.followUps,
          uncertainFlags: report.uncertainFlags,
          status: 'draft',
          currentVersion: nextVersion,
          modelUsed,
          generatedAt: new Date(),
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: aiMeetingNotes.meetingId,
          set: {
            executiveSummary: report.executiveSummary,
            discussionPoints: report.discussionPoints,
            decisions: report.decisions,
            pendingQuestions: report.pendingQuestions,
            followUps: report.followUps,
            uncertainFlags: report.uncertainFlags,
            status: 'draft',
            currentVersion: nextVersion,
            modelUsed,
            updatedAt: new Date(),
          },
        })
        .returning();

      await tx.delete(meetingActionItems).where(eq(meetingActionItems.noteId, savedNote.id));
      const actions =
        report.actionItems.length > 0
          ? await tx
              .insert(meetingActionItems)
              .values(
                report.actionItems.map((a) => ({
                  noteId: savedNote.id,
                  meetingId: job.meetingId,
                  title: a.title,
                  assigneeName: a.assigneeName || 'Unassigned',
                  dueDate: a.dueDate || null,
                  uncertainDeadline: Boolean(a.uncertainDeadline),
                  priority: a.priority,
                  status: 'open',
                })),
              )
              .returning()
          : [];

      await createNoteVersionSnapshot(tx, {
        note: savedNote,
        actionItems: actions,
        changeReason: 'generated',
        createdBy: job.createdBy,
        versionNumber: nextVersion,
      });

      return { note: savedNote, insertedActions: actions };
    });

    // Automatically deliver generated notes to the meeting creator/host (meeting.hostId)
    const [hostUser] = await db
      .select({ id: users.id, email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, meeting.hostId))
      .limit(1);

    let hostDelivery: HostDeliveryResult = {
      hostUserId: hostUser?.id ?? null,
      hostEmail: hostUser?.email ?? null,
      inAppNotified: false,
      emailSent: false,
      emailStatus: 'not_configured',
    };

    if (hostUser) {
      const flaggedCount = note.uncertainFlags?.length ?? 0;
      const [notif] = await db
        .insert(notifications)
        .values({
          userId: hostUser.id,
          kind: 'note_generated',
          title: `AI notes ready: ${meeting.title}`,
          body: `Report v${note.currentVersion} generated${flaggedCount > 0 ? ` with ${flaggedCount} item(s) flagged for review` : ''}. Review and approve before sharing with participants.`,
          linkPath: `/notes/${job.meetingId}`,
          read: false,
        })
        .returning();
      hostDelivery.inAppNotified = Boolean(notif);
      if (params.io && notif) {
        params.io.to(`user:${hostUser.id}`).emit('notification:new', notif);
      }

      const mailRes = await sendMeetingNotesEmail({
        to: hostUser.email,
        meetingTitle: meeting.title,
        meetingCode: meeting.code,
        note,
        actionItems: insertedActions,
        isHostCopy: true,
      });
      hostDelivery.emailSent = mailRes.sent;
      hostDelivery.emailStatus = mailRes.status;
    }

    const [completed] = await db
      .update(aiJobs)
      .set({
        status: 'completed',
        resultJson: {
          noteId: note.id,
          version: note.currentVersion,
          modelUsed,
          chunkCount,
          actionItemCount: insertedActions.length,
          hostEmail: hostDelivery.hostEmail,
          hostInAppNotified: hostDelivery.inAppNotified,
          hostEmailStatus: hostDelivery.emailStatus,
        },
        errorMessage: null,
        lockedBy: null,
        lockedAt: null,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(aiJobs.id, job.id))
      .returning();

    if (params.io && params.roomCode) {
      params.io.to(`room:${params.roomCode}`).emit('ai:job-updated', formatJobPublic(completed));
      params.io.to(`room:${params.roomCode}`).emit('notes:updated', { meetingId: job.meetingId, noteId: note.id });
    }

    logEvent('info', 'ai.notes_completed', {
      jobId: job.id,
      meetingId: job.meetingId,
      modelUsed,
      chunkCount,
      version: note.currentVersion,
      hostEmailStatus: hostDelivery.emailStatus,
    });

    return { note, actionItems: insertedActions, modelUsed, chunkCount, hostDelivery };
  } catch (err) {
    const attempts = locked?.attempts ?? job.attempts + 1;
    const maxAttempts = locked?.maxAttempts ?? job.maxAttempts;
    const transient = isTransientProviderError(err);
    const shouldRetry = transient && attempts < maxAttempts;
    const errMsg = err instanceof Error ? err.message : 'AI processing error';

    const [failed] = await db
      .update(aiJobs)
      .set({
        status: shouldRetry ? 'queued' : 'failed',
        errorMessage: errMsg.slice(0, 300),
        lockedBy: null,
        lockedAt: null,
        ...(shouldRetry ? {} : { completedAt: new Date() }),
        updatedAt: new Date(),
      })
      .where(eq(aiJobs.id, job.id))
      .returning();

    if (params.io && params.roomCode && failed) {
      params.io.to(`room:${params.roomCode}`).emit('ai:job-updated', formatJobPublic(failed));
    }

    if (shouldRetry) {
      const delay = computeBackoffDelayMs(attempts);
      logEvent('warn', 'ai.notes_retry_scheduled', { jobId: job.id, attempt: attempts, delayMs: delay });
      await new Promise((r) => setTimeout(r, delay));
      return executeGenerateNotesJob(params);
    }

    logEvent('error', 'ai.notes_failed', { jobId: job.id, meetingId: job.meetingId, attempts, error: errMsg });
    throw err;
  }
}

/**
 * Recovers orphaned 'running' AI jobs after a server restart or crash.
 * Returns jobs reset to 'queued' and jobs permanently marked 'failed' (exhausted retries).
 */
export async function recoverInterruptedAiJobs(staleMs = 2 * 60 * 1000): Promise<{
  requeued: number;
  failed: number;
}> {
  const cutoff = new Date(Date.now() - staleMs);
  const stuck = await db
    .select()
    .from(aiJobs)
    .where(and(eq(aiJobs.status, 'running'), lt(aiJobs.updatedAt, cutoff)));

  let requeued = 0;
  let failed = 0;
  for (const job of stuck) {
    if (job.attempts < job.maxAttempts) {
      await db
        .update(aiJobs)
        .set({
          status: 'queued',
          lockedBy: null,
          lockedAt: null,
          errorMessage: 'Recovered after interrupted worker execution.',
          updatedAt: new Date(),
        })
        .where(eq(aiJobs.id, job.id));
      requeued += 1;
    } else {
      await db
        .update(aiJobs)
        .set({
          status: 'failed',
          lockedBy: null,
          lockedAt: null,
          completedAt: new Date(),
          errorMessage: 'Job exceeded max retries after interruption.',
          updatedAt: new Date(),
        })
        .where(eq(aiJobs.id, job.id));
      failed += 1;
    }
  }
  if (requeued > 0 || failed > 0) {
    logEvent('info', 'ai.jobs_recovered', { requeued, failed });
  }
  return { requeued, failed };
}

/**
 * Whiteboard snapshot loading + transactional compaction to bound replay history.
 */
export async function loadWhiteboardState(boardId: string): Promise<{
  snapshotVersion: number;
  items: WhiteboardItem[];
  opsAfterSnapshot: number;
  latestSeq: number;
}> {
  const [snap] = await db
    .select()
    .from(whiteboardSnapshots)
    .where(eq(whiteboardSnapshots.whiteboardId, boardId))
    .orderBy(desc(whiteboardSnapshots.version))
    .limit(1);

  const baseSeq = snap?.compactedThroughSeq ?? 0;
  const ops = await db
    .select()
    .from(whiteboardOperations)
    .where(and(eq(whiteboardOperations.whiteboardId, boardId), sql`${whiteboardOperations.seq} > ${baseSeq}`))
    .orderBy(asc(whiteboardOperations.seq), asc(whiteboardOperations.createdAt));

  const baseItems: WhiteboardItem[] = Array.isArray(snap?.objects)
    ? (snap.objects as WhiteboardItem[])
    : [];

  const syntheticOps: WhiteboardOp[] = baseItems.map((item, idx) => ({
    opId: `snap-${snap?.version || 0}-${idx}`,
    type: 'create',
    payload: item as unknown as Record<string, unknown>,
  }));

  const deltaOps: WhiteboardOp[] = ops.map((o) => ({
    opId: o.opId,
    type: o.type as WhiteboardOp['type'],
    payload: (o.payload as Record<string, unknown>) || {},
  }));

  const items = applyWhiteboardOps([...syntheticOps, ...deltaOps]);
  const latestSeq = ops.length > 0 ? Math.max(...ops.map((o) => o.seq)) : baseSeq;

  return {
    snapshotVersion: snap?.version ?? 0,
    items,
    opsAfterSnapshot: ops.length,
    latestSeq,
  };
}

export async function compactWhiteboardNow(
  boardId: string,
  userId: string | null,
  force = false,
): Promise<{ compacted: boolean; version: number; prunedOps: number; objectCount: number }> {
  return db.transaction(async (tx) => {
    const [latestSnap] = await tx
      .select()
      .from(whiteboardSnapshots)
      .where(eq(whiteboardSnapshots.whiteboardId, boardId))
      .orderBy(desc(whiteboardSnapshots.version))
      .limit(1);

    const baseSeq = latestSnap?.compactedThroughSeq ?? 0;
    const ops = await tx
      .select()
      .from(whiteboardOperations)
      .where(and(eq(whiteboardOperations.whiteboardId, boardId), sql`${whiteboardOperations.seq} > ${baseSeq}`))
      .orderBy(asc(whiteboardOperations.seq), asc(whiteboardOperations.createdAt));

    if (!force && !shouldCompactWhiteboard(ops.length, 40)) {
      return {
        compacted: false,
        version: latestSnap?.version ?? 0,
        prunedOps: 0,
        objectCount: Array.isArray(latestSnap?.objects) ? latestSnap.objects.length : 0,
      };
    }
    if (ops.length === 0) {
      return {
        compacted: false,
        version: latestSnap?.version ?? 0,
        prunedOps: 0,
        objectCount: Array.isArray(latestSnap?.objects) ? latestSnap.objects.length : 0,
      };
    }

    const baseItems: WhiteboardItem[] = Array.isArray(latestSnap?.objects)
      ? (latestSnap.objects as WhiteboardItem[])
      : [];
    const syntheticOps: WhiteboardOp[] = baseItems.map((item, idx) => ({
      opId: `snap-${latestSnap?.version || 0}-${idx}`,
      type: 'create',
      payload: item as unknown as Record<string, unknown>,
    }));
    const deltaOps: WhiteboardOp[] = ops.map((o) => ({
      opId: o.opId,
      type: o.type as WhiteboardOp['type'],
      payload: (o.payload as Record<string, unknown>) || {},
    }));
    const merged = applyWhiteboardOps([...syntheticOps, ...deltaOps]);
    const newVersion = (latestSnap?.version ?? 0) + 1;
    const throughSeq = Math.max(...ops.map((o) => o.seq));

    await tx.insert(whiteboardSnapshots).values({
      whiteboardId: boardId,
      version: newVersion,
      objects: merged,
      compactedThroughSeq: throughSeq,
      createdBy: userId,
    });

    await tx
      .update(whiteboards)
      .set({ latestSnapshotVersion: newVersion, updatedAt: new Date() })
      .where(eq(whiteboards.id, boardId));

    const deleted = await tx
      .delete(whiteboardOperations)
      .where(
        and(
          eq(whiteboardOperations.whiteboardId, boardId),
          sql`${whiteboardOperations.seq} <= ${throughSeq}`,
        ),
      )
      .returning({ id: whiteboardOperations.id });

    return {
      compacted: true,
      version: newVersion,
      prunedOps: deleted.length,
      objectCount: merged.length,
    };
  });
}
