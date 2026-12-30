import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const schemaMigrations = pgTable('schema_migrations', {
  version: text('version').primaryKey(),
  name: text('name').notNull(),
  appliedAt: timestamp('applied_at').defaultNow().notNull(),
});

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash'),
    name: text('name').notNull(),
    title: text('title').notNull().default('Team Member'),
    department: text('department').notNull().default('Product'),
    avatarUrl: text('avatar_url'),
    role: text('role').notNull().default('host'), // 'user' | 'host' | 'admin'
    status: text('status').notNull().default('active'), // 'active' | 'suspended'
    authProvider: text('auth_provider').notNull().default('google'), // 'google' | 'password' | 'demo'
    emailVerified: boolean('email_verified').notNull().default(false),
    verificationToken: text('verification_token'),
    verificationExpiresAt: timestamp('verification_expires_at'),
    resetToken: text('reset_token'),
    resetExpiresAt: timestamp('reset_expires_at'),
    failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until'),
    lastLoginAt: timestamp('last_login_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('users_email_idx').on(table.email),
    index('users_uid_idx').on(table.uid),
  ],
);

export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    plan: text('plan').notNull().default('free'), // 'free' | 'team' | 'enterprise'
    retentionDays: integer('retention_days').notNull().default(90),
    transcriptRetentionDays: integer('transcript_retention_days').notNull().default(90),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('workspaces_owner_idx').on(table.ownerId),
    index('workspaces_slug_idx').on(table.slug),
  ],
);

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('member'), // 'owner' | 'admin' | 'member' | 'guest'
    status: text('status').notNull().default('active'), // 'active' | 'invited' | 'removed'
    joinedAt: timestamp('joined_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('workspace_members_ws_user_uidx').on(table.workspaceId, table.userId),
    index('workspace_members_user_idx').on(table.userId),
  ],
);

export const workspaceInvitations = pgTable(
  'workspace_invitations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').notNull().default('member'), // 'admin' | 'member' | 'guest'
    invitedBy: uuid('invited_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    status: text('status').notNull().default('pending'), // 'pending' | 'accepted' | 'revoked' | 'expired'
    expiresAt: timestamp('expires_at').notNull(),
    acceptedAt: timestamp('accepted_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('ws_invites_workspace_idx').on(table.workspaceId),
    index('ws_invites_email_idx').on(table.email),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
    tokenHash: text('token_hash').notNull().unique(),
    csrfTokenHash: text('csrf_token_hash'),
    authMethod: text('auth_method').notNull().default('password'), // 'google' | 'password' | 'demo'
    userAgent: text('user_agent'),
    ipPrefix: text('ip_prefix'),
    lastSeenAt: timestamp('last_seen_at').defaultNow().notNull(),
    revokedAt: timestamp('revoked_at'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('sessions_user_idx').on(table.userId),
    index('sessions_expires_idx').on(table.expiresAt),
  ],
);

export const meetings = pgTable(
  'meetings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull().unique(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    hostId: uuid('host_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    scheduledAt: timestamp('scheduled_at'),
    durationMinutes: integer('duration_minutes').notNull().default(45),
    status: text('status').notNull().default('scheduled'), // 'scheduled' | 'live' | 'ended'
    transcriptionEnabled: boolean('transcription_enabled').notNull().default(false),
    waitingRoomEnabled: boolean('waiting_room_enabled').notNull().default(false),
    consentPolicy: text('consent_policy').notNull().default('host_or_all'), // 'host_or_all' | 'all_active'
    retentionDays: integer('retention_days').notNull().default(90),
    purgeAfter: timestamp('purge_after'),
    passcodeHash: text('passcode_hash'),
    isDemo: boolean('is_demo').notNull().default(false),
    startedAt: timestamp('started_at'),
    endedAt: timestamp('ended_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('meetings_code_idx').on(table.code),
    index('meetings_host_idx').on(table.hostId),
    index('meetings_status_idx').on(table.status),
    index('meetings_ws_status_sched_idx').on(table.workspaceId, table.status, table.scheduledAt),
  ],
);

export const meetingParticipants = pgTable(
  'meeting_participants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    displayName: text('display_name').notNull(),
    email: text('email'),
    role: text('role').notNull().default('participant'), // 'host' | 'cohost' | 'participant'
    status: text('status').notNull().default('invited'), // 'invited' | 'joined' | 'left'
    joinedAt: timestamp('joined_at'),
    leftAt: timestamp('left_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('participants_meeting_idx').on(table.meetingId),
    index('participants_meeting_user_idx').on(table.meetingId, table.userId),
  ],
);

export const meetingInvitations = pgTable(
  'meeting_invitations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    invitedBy: uuid('invited_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('pending'), // 'pending' | 'accepted' | 'declined'
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('invitations_meeting_idx').on(table.meetingId)],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id').references(() => users.id, { onDelete: 'set null' }),
    senderName: text('sender_name').notNull(),
    body: text('body').notNull(),
    kind: text('kind').notNull().default('text'), // 'text' | 'system' | 'file'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('chat_meeting_created_idx').on(table.meetingId, table.createdAt)],
);

export const sharedFiles = pgTable(
  'shared_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
    meetingId: uuid('meeting_id').references(() => meetings.id, { onDelete: 'set null' }),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    originalName: text('original_name').notNull(),
    storedName: text('stored_name').notNull().unique(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    visibility: text('visibility').notNull().default('meeting'), // 'private' | 'meeting' | 'team'
    storageBackend: text('storage_backend').notNull().default('local'), // 'local' | 's3'
    purgeAfter: timestamp('purge_after'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('files_owner_idx').on(table.ownerId),
    index('files_meeting_idx').on(table.meetingId),
    index('files_ws_created_idx').on(table.workspaceId, table.createdAt),
  ],
);

export const whiteboards = pgTable(
  'whiteboards',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
    meetingId: uuid('meeting_id').references(() => meetings.id, { onDelete: 'set null' }),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    latestSnapshotVersion: integer('latest_snapshot_version').notNull().default(0),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('whiteboards_owner_idx').on(table.ownerId),
    index('whiteboards_meeting_idx').on(table.meetingId),
    index('whiteboards_ws_updated_idx').on(table.workspaceId, table.updatedAt),
  ],
);

export const whiteboardOperations = pgTable(
  'whiteboard_operations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    whiteboardId: uuid('whiteboard_id')
      .notNull()
      .references(() => whiteboards.id, { onDelete: 'cascade' }),
    opId: text('op_id').notNull().unique(),
    seq: integer('seq').notNull().default(0),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    userName: text('user_name').notNull(),
    type: text('type').notNull(), // 'create' | 'update' | 'delete' | 'clear'
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('wb_ops_board_idx').on(table.whiteboardId),
    index('wb_ops_board_seq_idx').on(table.whiteboardId, table.seq),
  ],
);

export const whiteboardSnapshots = pgTable(
  'whiteboard_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    whiteboardId: uuid('whiteboard_id')
      .notNull()
      .references(() => whiteboards.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    objects: jsonb('objects').notNull().default([]),
    compactedThroughSeq: integer('compacted_through_seq').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('wb_snap_board_ver_uidx').on(table.whiteboardId, table.version)],
);

export const meetingTranscripts = pgTable(
  'meeting_transcripts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    meetingId: uuid('meeting_id')
      .notNull()
      .unique()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('idle'), // 'idle' | 'recording' | 'processing' | 'ready' | 'stopped'
    retentionDays: integer('retention_days').notNull().default(90),
    purgeAfter: timestamp('purge_after'),
    chunkCount: integer('chunk_count').notNull().default(0),
    startedAt: timestamp('started_at'),
    endedAt: timestamp('ended_at'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('transcripts_meeting_idx').on(table.meetingId)],
);

export const transcriptSpeakers = pgTable(
  'transcript_speakers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    transcriptId: uuid('transcript_id')
      .notNull()
      .references(() => meetingTranscripts.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    displayName: text('display_name').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    confidence: text('confidence').notNull().default('unassigned'), // 'verified' | 'inferred' | 'unassigned'
    color: text('color').notNull().default('#CFFF74'),
  },
  (table) => [
    index('speakers_transcript_idx').on(table.transcriptId),
    uniqueIndex('speakers_transcript_label_uidx').on(table.transcriptId, table.label),
  ],
);

export const transcriptSegments = pgTable(
  'transcript_segments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    transcriptId: uuid('transcript_id')
      .notNull()
      .references(() => meetingTranscripts.id, { onDelete: 'cascade' }),
    speakerId: uuid('speaker_id').references(() => transcriptSpeakers.id, { onDelete: 'set null' }),
    speakerLabel: text('speaker_label').notNull(),
    timestampMs: integer('timestamp_ms').notNull().default(0),
    text: text('text').notNull(),
    confidence: text('confidence').notNull().default('inferred'), // 'verified' | 'inferred' | 'unassigned'
    isPartial: boolean('is_partial').notNull().default(false),
    overlapWarning: boolean('overlap_warning').notNull().default(false),
    sourceChunkId: text('source_chunk_id'),
    edited: boolean('edited').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('segments_transcript_idx').on(table.transcriptId),
    index('segments_transcript_ts_idx').on(table.transcriptId, table.timestampMs, table.createdAt),
  ],
);

export const aiMeetingNotes = pgTable(
  'ai_meeting_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    meetingId: uuid('meeting_id')
      .notNull()
      .unique()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    executiveSummary: text('executive_summary').notNull().default(''),
    discussionPoints: jsonb('discussion_points').$type<string[]>().notNull().default([]),
    decisions: jsonb('decisions')
      .$type<Array<{ text: string; uncertain: boolean; owner?: string }>>()
      .notNull()
      .default([]),
    pendingQuestions: jsonb('pending_questions').$type<string[]>().notNull().default([]),
    followUps: jsonb('follow_ups').$type<string[]>().notNull().default([]),
    uncertainFlags: jsonb('uncertain_flags').$type<string[]>().notNull().default([]),
    status: text('status').notNull().default('draft'), // 'draft' | 'approved' | 'shared'
    currentVersion: integer('current_version').notNull().default(1),
    modelUsed: text('model_used').notNull().default('gemini-helium'),
    generatedAt: timestamp('generated_at').defaultNow().notNull(),
    approvedAt: timestamp('approved_at'),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('notes_meeting_idx').on(table.meetingId)],
);

export const aiNoteVersions = pgTable(
  'ai_note_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    noteId: uuid('note_id')
      .notNull()
      .references(() => aiMeetingNotes.id, { onDelete: 'cascade' }),
    versionNumber: integer('version_number').notNull(),
    snapshotJson: jsonb('snapshot_json').notNull(),
    changeReason: text('change_reason').notNull().default('generated'), // 'generated' | 'edited' | 'approved' | 'shared'
    modelUsed: text('model_used').notNull().default('gemini-helium'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('note_versions_note_ver_uidx').on(table.noteId, table.versionNumber)],
);

export const aiJobs = pgTable(
  'ai_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    jobType: text('job_type').notNull(), // 'transcribe_audio' | 'transcribe_chunk' | 'generate_notes'
    idempotencyKey: text('idempotency_key').notNull().unique(),
    status: text('status').notNull().default('queued'), // 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    payloadJson: jsonb('payload_json').notNull().default({}),
    resultJson: jsonb('result_json'),
    errorMessage: text('error_message'),
    lockedBy: text('locked_by'),
    lockedAt: timestamp('locked_at'),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('ai_jobs_status_updated_idx').on(table.status, table.updatedAt),
    index('ai_jobs_meeting_created_idx').on(table.meetingId, table.createdAt),
  ],
);

export const meetingActionItems = pgTable(
  'meeting_action_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    noteId: uuid('note_id')
      .notNull()
      .references(() => aiMeetingNotes.id, { onDelete: 'cascade' }),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    assigneeName: text('assignee_name').notNull().default('Unassigned'),
    assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
    dueDate: text('due_date'),
    uncertainDeadline: boolean('uncertain_deadline').notNull().default(false),
    priority: text('priority').notNull().default('medium'), // 'low' | 'medium' | 'high'
    status: text('status').notNull().default('open'), // 'open' | 'in_progress' | 'done'
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('actions_note_idx').on(table.noteId),
    index('actions_meeting_idx').on(table.meetingId),
    index('actions_assignee_status_idx').on(table.assigneeId, table.status),
  ],
);

export const noteShares = pgTable(
  'note_shares',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    noteId: uuid('note_id')
      .notNull()
      .references(() => aiMeetingNotes.id, { onDelete: 'cascade' }),
    sharedWithEmail: text('shared_with_email').notNull(),
    sharedWithUserId: uuid('shared_with_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    sharedBy: uuid('shared_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    permission: text('permission').notNull().default('view'), // 'view' | 'comment'
    sharedAt: timestamp('shared_at').defaultNow().notNull(),
  },
  (table) => [
    index('note_shares_note_idx').on(table.noteId),
    index('note_shares_note_email_idx').on(table.noteId, table.sharedWithEmail),
  ],
);

export const transcriptionConsents = pgTable(
  'transcription_consents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    participantName: text('participant_name').notNull(),
    consented: boolean('consented').notNull().default(false),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('consents_meeting_idx').on(table.meetingId),
    index('consents_meeting_user_idx').on(table.meetingId, table.userId),
  ],
);

export const consentEvents = pgTable(
  'consent_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    meetingId: uuid('meeting_id')
      .notNull()
      .references(() => meetings.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    participantName: text('participant_name').notNull(),
    action: text('action').notNull(), // 'granted' | 'withdrawn' | 'transcription_started' | 'transcription_stopped' | 'retention_updated'
    policyVersion: text('policy_version').notNull().default('v1'),
    reason: text('reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('consent_events_meeting_created_idx').on(table.meetingId, table.createdAt)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('meeting'), // 'meeting' | 'note_shared' | 'action_item' | 'file' | 'security' | 'workspace'
    title: text('title').notNull(),
    body: text('body').notNull(),
    linkPath: text('link_path'),
    read: boolean('read').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('notifications_user_read_idx').on(table.userId, table.read, table.createdAt)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'set null' }),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    actorEmail: text('actor_email').notNull(),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    requestId: text('request_id'),
    ipPrefix: text('ip_prefix'),
    metadata: jsonb('metadata').notNull().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('audit_created_idx').on(table.createdAt),
    index('audit_ws_created_idx').on(table.workspaceId, table.createdAt),
    index('audit_actor_created_idx').on(table.actorId, table.createdAt),
  ],
);

export const abuseReports = pgTable(
  'abuse_reports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
    reporterEmail: text('reporter_email').notNull(),
    targetType: text('target_type').notNull(), // 'meeting' | 'user' | 'file' | 'note'
    targetId: text('target_id'),
    reason: text('reason').notNull(),
    details: text('details').notNull().default(''),
    status: text('status').notNull().default('open'), // 'open' | 'reviewing' | 'resolved'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('abuse_status_idx').on(table.status)],
);
