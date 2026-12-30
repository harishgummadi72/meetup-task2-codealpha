/**
 * @meetup/shared
 * Canonical workspace exports for Meetup brand tokens, domain types, and pure logic.
 */

export const MEETUP_BRAND = {
  name: 'Meetup',
  tagline: 'Meet. Collaborate. Create.',
  colors: {
    warmLime: '#CFFF74',
    oliveInk: '#2F3A1D',
    deepBackground: '#151A11',
    elevatedSurface: '#202719',
    cardBackground: '#293221',
    border: '#3A4630',
    primaryText: '#F5F6EF',
    secondaryText: '#A5AD98',
    mutedText: '#747E68',
  },
  typography: {
    heading: 'Plus Jakarta Sans',
    body: 'Inter',
    mono: 'JetBrains Mono',
  },
} as const;

export type {
  UserProfile,
  MeetingRecord,
  MeetingParticipant,
  ChatMessage,
  TranscriptSpeaker,
  TranscriptSegment,
  DecisionItem,
  ActionItemRecord,
  AiNoteRecord,
  SharedFileRecord,
  WhiteboardRecord,
  NotificationRecord,
  ConsentRecord,
  SystemCapabilities,
  AppSection,
} from '../../../src/types/meetup.ts';

export type { WhiteboardItem, WhiteboardOp } from '../../../src/utils/meetupLogic.ts';

export {
  generateMeetingCode,
  normalizeMeetingCode,
  isValidMeetingCode,
  formatDuration,
  formatTimestampMs,
  formatFileSize,
  ALLOWED_UPLOAD_EXTENSIONS,
  MAX_UPLOAD_BYTES,
  validateUploadMeta,
  applyWhiteboardOps,
  evaluatePasswordStrength,
  canAccessAdmin,
  parseTranscriptLines,
  buildMeetingReportMarkdown,
} from '../../../src/utils/meetupLogic.ts';
