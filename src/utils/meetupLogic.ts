export interface WhiteboardItem {
  id: string;
  kind: 'pen' | 'highlighter' | 'rect' | 'ellipse' | 'line' | 'arrow' | 'text' | 'sticky';
  color: string;
  size: number;
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  points?: Array<{ x: number; y: number }>;
  text?: string;
  fill?: string;
  author?: string;
}

export interface WhiteboardOp {
  opId: string;
  type: 'create' | 'update' | 'delete' | 'clear';
  payload: Record<string, unknown>;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateMeetingCode(seedRandom?: () => number): string {
  const rng = seedRandom ?? Math.random;
  const part = (len: number) =>
    Array.from({ length: len }, () => CODE_CHARS[Math.floor(rng() * CODE_CHARS.length)]).join('');
  return `${part(3)}-${part(4)}-${part(3)}`;
}

export function normalizeMeetingCode(input: string): string {
  return input
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '');
}

export function isValidMeetingCode(input: string): boolean {
  const cleaned = normalizeMeetingCode(input);
  return /^[A-Z0-9]{3}-[A-Z0-9]{4}-[A-Z0-9]{3}$/.test(cleaned) || /^[A-Z0-9-]{4,16}$/.test(cleaned);
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatTimestampMs(ms: number): string {
  return formatDuration(Math.floor(Math.max(0, ms) / 1000));
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.doc',
  '.docx',
  '.ppt',
  '.pptx',
  '.xls',
  '.xlsx',
  '.mp3',
  '.wav',
  '.webm',
  '.m4a',
]);

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB

export function validateUploadMeta(fileName: string, sizeBytes: number): { ok: boolean; error?: string } {
  if (!fileName || fileName.trim().length === 0) {
    return { ok: false, error: 'File name is required.' };
  }
  const lower = fileName.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';
  if (!ext || !ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
    return { ok: false, error: `File type "${ext || 'unknown'}" is not permitted.` };
  }
  if (sizeBytes <= 0) {
    return { ok: false, error: 'File cannot be empty.' };
  }
  if (sizeBytes > MAX_UPLOAD_BYTES) {
    return { ok: false, error: 'File exceeds the 20 MB limit.' };
  }
  return { ok: true };
}

export function applyWhiteboardOps(ops: WhiteboardOp[]): WhiteboardItem[] {
  const items = new Map<string, WhiteboardItem>();
  const seenOps = new Set<string>();

  for (const op of ops) {
    if (seenOps.has(op.opId)) continue;
    seenOps.add(op.opId);

    if (op.type === 'clear') {
      items.clear();
      continue;
    }

    if (op.type === 'create') {
      const item = op.payload as unknown as WhiteboardItem;
      if (item && typeof item.id === 'string' && !items.has(item.id)) {
        items.set(item.id, item);
      }
      continue;
    }

    if (op.type === 'update') {
      const patch = op.payload as unknown as Partial<WhiteboardItem> & { id?: string };
      if (patch && typeof patch.id === 'string' && items.has(patch.id)) {
        const current = items.get(patch.id)!;
        items.set(patch.id, { ...current, ...patch });
      }
      continue;
    }

    if (op.type === 'delete') {
      const id = (op.payload as { id?: string })?.id;
      if (typeof id === 'string') {
        items.delete(id);
      }
    }
  }

  return Array.from(items.values());
}

export function evaluatePasswordStrength(password: string): {
  score: number;
  label: 'Too short' | 'Weak' | 'Fair' | 'Strong';
  valid: boolean;
} {
  if (password.length < 8) return { score: 0, label: 'Too short', valid: false };
  let score = 1;
  if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^A-Za-z0-9]/.test(password) || password.length >= 12) score += 1;

  if (score <= 1) return { score, label: 'Weak', valid: true };
  if (score === 2) return { score, label: 'Fair', valid: true };
  return { score, label: 'Strong', valid: true };
}

export function canAccessAdmin(role: string | undefined | null): boolean {
  return role === 'admin';
}

export function parseTranscriptLines(
  rawText: string,
): Array<{ speakerLabel: string; timestampMs: number; text: string }> {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const results: Array<{ speakerLabel: string; timestampMs: number; text: string }> = [];
  let fallbackMs = 0;

  for (const line of lines) {
    // Matches optional [00:12] or 00:12 followed by "Speaker: text"
    const match = line.match(/^(?:\[?(\d{1,2}):(\d{2})(?::(\d{2}))?\]?\s*)?([^:]{1,40}):\s*(.+)$/);
    if (match) {
      let timestampMs = fallbackMs;
      if (match[1] && match[2]) {
        const a = Number(match[1]);
        const b = Number(match[2]);
        const c = match[3] ? Number(match[3]) : null;
        timestampMs = c !== null ? (a * 3600 + b * 60 + c) * 1000 : (a * 60 + b) * 1000;
      }
      results.push({
        speakerLabel: match[4].trim(),
        timestampMs,
        text: match[5].trim(),
      });
      fallbackMs = timestampMs + 15000;
    } else {
      results.push({
        speakerLabel: 'Speaker 1 (Unassigned)',
        timestampMs: fallbackMs,
        text: line,
      });
      fallbackMs += 15000;
    }
  }

  return results;
}

export function buildMeetingReportMarkdown(report: {
  title: string;
  date: string;
  durationMinutes: number;
  participants: string[];
  executiveSummary: string;
  discussionPoints: string[];
  decisions: Array<{ text: string; uncertain: boolean; owner?: string }>;
  actionItems: Array<{
    title: string;
    assigneeName: string;
    dueDate: string | null;
    uncertainDeadline: boolean;
    status: string;
  }>;
  pendingQuestions: string[];
  followUps: string[];
}): string {
  const lines: string[] = [
    `# ${report.title}`,
    `Date: ${report.date} | Duration: ${report.durationMinutes} min`,
    `Participants: ${report.participants.join(', ') || 'None listed'}`,
    '',
    '## Executive Summary',
    report.executiveSummary || 'No summary generated yet.',
    '',
    '## Key Discussion Points',
    ...report.discussionPoints.map((p) => `- ${p}`),
    '',
    '## Decisions',
    ...report.decisions.map(
      (d) => `- ${d.text}${d.owner ? ` (Owner: ${d.owner})` : ''}${d.uncertain ? ' [Needs Review]' : ''}`,
    ),
    '',
    '## Action Items',
    ...report.actionItems.map(
      (a) =>
        `- [${a.status === 'done' ? 'x' : ' '}] ${a.title} — ${a.assigneeName}${
          a.dueDate ? ` (Due: ${a.dueDate}${a.uncertainDeadline ? ' — Needs Review' : ''})` : ' (Deadline TBD)'
        }`,
    ),
    '',
    '## Pending Questions',
    ...report.pendingQuestions.map((q) => `- ${q}`),
    '',
    '## Follow-Ups',
    ...report.followUps.map((f) => `- ${f}`),
  ];

  return lines.join('\n');
}
