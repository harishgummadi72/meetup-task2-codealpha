/**
 * @meetup/db/schema
 * Authoritative PostgreSQL schema powered by Drizzle ORM (re-exporting src/db/schema.ts).
 * Includes core identity tables (`users`, `sessions`) plus Meetup meetings, whiteboards,
 * shared files, AI meeting notes, consent records, notifications, and audit logs.
 */

export {
  users,
  sessions,
  meetings,
  meetingParticipants,
  meetingInvitations,
  chatMessages,
  sharedFiles,
  whiteboards,
  whiteboardOperations,
  meetingTranscripts,
  transcriptSpeakers,
  transcriptSegments,
  aiMeetingNotes,
  meetingActionItems,
  noteShares,
  transcriptionConsents,
  notifications,
  auditLogs,
  abuseReports,
} from '../../../src/db/schema.ts';
