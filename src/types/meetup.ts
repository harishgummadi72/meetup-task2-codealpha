export interface UserProfile {
  id: string;
  uid: string;
  email: string;
  name: string;
  title: string;
  department: string;
  avatarUrl: string | null;
  role: 'user' | 'host' | 'admin' | string;
  status: 'active' | 'suspended' | string;
  authProvider: 'google' | 'password' | 'demo' | string;
  emailVerified: boolean;
}

export interface WorkspaceSummary {
  id: string;
  slug: string;
  name: string;
  plan: string;
  retentionDays: number;
  transcriptRetentionDays: number;
  role: 'owner' | 'admin' | 'member' | 'guest' | string;
  ownerId: string;
}

export interface WorkspaceMemberRecord {
  id: string;
  userId: string;
  role: string;
  status: string;
  joinedAt: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  title: string;
}

export interface WorkspaceInviteRecord {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string;
  createdAt?: string;
}

export interface MeetingRecord {
  id: string;
  workspaceId?: string | null;
  code: string;
  title: string;
  description: string;
  hostId: string;
  scheduledAt: string | null;
  durationMinutes: number;
  status: 'scheduled' | 'live' | 'ended' | string;
  transcriptionEnabled: boolean;
  waitingRoomEnabled: boolean;
  consentPolicy?: 'host_or_all' | 'all_active' | string;
  retentionDays?: number;
  purgeAfter?: string | null;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  participantCount?: number;
}

export type RoomRole = 'host' | 'cohost' | 'participant';

export interface MeetingParticipant {
  id: string;
  meetingId: string;
  userId: string | null;
  displayName: string;
  email: string | null;
  role: RoomRole | string;
  status: string;
  joinedAt: string | null;
}

export interface RoomPeer {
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

export interface HostStatusPayload {
  code: string;
  status: 'present' | 'reconnecting' | 'cohost_acting' | 'ended';
  graceUntilMs: number | null;
  actingHostUserId: string | null;
  hostName: string;
}

export interface ChatMessage {
  id: string;
  meetingId: string;
  senderId: string | null;
  senderName: string;
  body: string;
  kind: string;
  createdAt: string;
}

export interface TranscriptSpeaker {
  id: string;
  transcriptId: string;
  label: string;
  displayName: string;
  confidence: 'verified' | 'inferred' | 'unassigned' | string;
  color: string;
}

export interface TranscriptSegment {
  id: string;
  transcriptId: string;
  speakerId: string | null;
  speakerLabel: string;
  timestampMs: number;
  text: string;
  confidence?: 'verified' | 'inferred' | 'unassigned' | string;
  isPartial?: boolean;
  overlapWarning?: boolean;
  sourceChunkId?: string | null;
  edited: boolean;
  createdAt: string;
}

export interface DecisionItem {
  text: string;
  uncertain: boolean;
  owner?: string;
}

export interface ActionItemRecord {
  id: string;
  noteId: string;
  meetingId: string;
  title: string;
  assigneeName: string;
  dueDate: string | null;
  uncertainDeadline: boolean;
  priority: 'low' | 'medium' | 'high' | string;
  status: 'open' | 'in_progress' | 'done' | string;
  createdAt: string;
}

export interface AiNoteRecord {
  id: string;
  meetingId: string;
  executiveSummary: string;
  discussionPoints: string[];
  decisions: DecisionItem[];
  pendingQuestions: string[];
  followUps: string[];
  uncertainFlags: string[];
  status: 'draft' | 'approved' | 'shared' | string;
  currentVersion?: number;
  modelUsed: string;
  generatedAt: string;
  approvedAt: string | null;
  updatedAt?: string;
  meetingTitle?: string;
  meetingCode?: string;
  durationMinutes?: number;
  actionItemCount?: number;
}

export interface AiNoteVersionRecord {
  id: string;
  noteId: string;
  versionNumber: number;
  changeReason: string;
  modelUsed: string;
  createdAt: string;
  snapshotJson: {
    executiveSummary?: string;
    discussionPoints?: string[];
    decisions?: DecisionItem[];
    status?: string;
    actionItems?: Array<{ title: string; assigneeName: string; dueDate?: string | null; status?: string }>;
  };
}

export interface AiJobRecord {
  id: string;
  meetingId: string;
  jobType: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | string;
  attempts: number;
  maxAttempts: number;
  resultJson?: Record<string, unknown> | null;
  errorMessage?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConsentEventRecord {
  id: string;
  meetingId: string;
  userId: string | null;
  participantName: string;
  action: string;
  policyVersion: string;
  reason?: string | null;
  createdAt: string;
}

export interface ConsentGateStatus {
  allowed: boolean;
  reason?: string;
  policy: string;
  missingParticipants: string[];
  withdrawnParticipants: string[];
}

export interface SharedFileRecord {
  id: string;
  meetingId: string | null;
  ownerId: string;
  ownerName?: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  visibility: 'private' | 'meeting' | 'team' | string;
  storageBackend: string;
  createdAt: string;
}

export interface WhiteboardRecord {
  id: string;
  workspaceId?: string | null;
  meetingId: string | null;
  ownerId: string;
  title: string;
  description: string;
  latestSnapshotVersion?: number;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationRecord {
  id: string;
  userId: string;
  kind: string;
  title: string;
  body: string;
  linkPath: string | null;
  read: boolean;
  createdAt: string;
}

export interface ConsentRecord {
  id: string;
  meetingId: string;
  userId: string | null;
  participantName: string;
  consented: boolean;
  updatedAt: string;
}

export interface SystemCapabilities {
  livekitConfigured: boolean;
  s3Configured: boolean;
  redisConfigured: boolean;
  geminiConfigured: boolean;
  smtpConfigured?: boolean;
  transportEncryption: string;
  e2eeStatus: string;
  passwordHashAlgorithm?: string;
  sessionCookiePolicy?: string;
  databaseTransport?: string;
  databaseTlsEnabled?: boolean;
}

export interface ActiveSessionRecord {
  id: string;
  authMethod: string;
  userAgent: string | null;
  ipPrefix: string | null;
  lastSeenAt: string;
  expiresAt: string;
  createdAt: string;
  current: boolean;
}

export type AppSection =
  | 'overview'
  | 'meetings'
  | 'notes'
  | 'whiteboards'
  | 'files'
  | 'contacts'
  | 'notifications'
  | 'settings'
  | 'admin';
