import { z } from 'zod';

export const aiStructuredReportSchema = z.object({
  executiveSummary: z.string().trim().min(1).max(4000),
  discussionPoints: z.array(z.string().trim().min(1).max(500)).max(40).default([]),
  decisions: z
    .array(
      z.object({
        text: z.string().trim().min(1).max(500),
        uncertain: z.boolean(),
        owner: z.string().trim().max(120).optional(),
      }),
    )
    .max(30)
    .default([]),
  actionItems: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(300),
        assigneeName: z.string().trim().min(1).max(120).default('Unassigned'),
        dueDate: z.string().trim().max(80).optional().nullable(),
        uncertainDeadline: z.boolean().default(true),
        priority: z.preprocess((val) => {
          const s = String(val ?? 'medium').trim().toLowerCase();
          if (s === 'low' || s === 'medium' || s === 'high') return s;
          if (s === 'urgent' || s === 'critical' || s === 'p0' || s === 'p1') return 'high';
          return 'medium';
        }, z.enum(['low', 'medium', 'high'])).default('medium'),
      }),
    )
    .max(50)
    .default([]),
  pendingQuestions: z.array(z.string().trim().min(1).max(400)).max(30).default([]),
  followUps: z.array(z.string().trim().min(1).max(400)).max(30).default([]),
  uncertainFlags: z.array(z.string().trim().min(1).max(400)).max(40).default([]),
});

export type ValidatedAiReport = z.infer<typeof aiStructuredReportSchema>;

export interface ConsentParticipantStatus {
  userId: string | null;
  participantName: string;
  consented: boolean;
}

export function evaluateTranscriptionConsent(params: {
  policy: 'host_or_all' | 'all_active' | string;
  transcriptionEnabled: boolean;
  hostConsented: boolean;
  activeParticipants: ConsentParticipantStatus[];
}): { allowed: boolean; reason?: string; missingParticipants: string[]; withdrawnParticipants: string[] } {
  if (!params.transcriptionEnabled) {
    return {
      allowed: false,
      reason: 'Transcription is currently stopped or disabled for this meeting.',
      missingParticipants: [],
      withdrawnParticipants: [],
    };
  }

  const withdrawn = params.activeParticipants
    .filter((p) => !p.consented)
    .map((p) => p.participantName);

  if (params.policy === 'all_active') {
    if (params.activeParticipants.length === 0) {
      return {
        allowed: params.hostConsented,
        reason: params.hostConsented ? undefined : 'Host consent is required before audio processing.',
        missingParticipants: params.hostConsented ? [] : ['Host'],
        withdrawnParticipants: [],
      };
    }
    if (withdrawn.length > 0) {
      return {
        allowed: false,
        reason: `Waiting for consent from: ${withdrawn.join(', ')}.`,
        missingParticipants: withdrawn,
        withdrawnParticipants: withdrawn,
      };
    }
    return { allowed: true, missingParticipants: [], withdrawnParticipants: [] };
  }

  // 'host_or_all': host must consent, and any explicit withdrawal halts capture
  if (!params.hostConsented) {
    return {
      allowed: false,
      reason: 'Host consent must be recorded before processing meeting audio.',
      missingParticipants: ['Host'],
      withdrawnParticipants: withdrawn,
    };
  }

  return { allowed: true, missingParticipants: [], withdrawnParticipants: withdrawn };
}

export interface ParsedTranscriptSegment {
  speakerLabel: string;
  timestampMs: number;
  text: string;
  overlapWarning: boolean;
  confidence: 'verified' | 'inferred' | 'unassigned';
}

export function parseDiarizedTranscript(
  rawText: string,
  baseOffsetMs = 0,
): ParsedTranscriptSegment[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const results: ParsedTranscriptSegment[] = [];
  let fallbackMs = baseOffsetMs;

  for (const line of lines) {
    // Ignore pure silence markers emitted by audio model
    if (/^\[?(silent|silence|no speech|inaudible only)\]?\.?$/i.test(line)) {
      continue;
    }

    const hasOverlap =
      /\[(?:overlap|overlapping|crosstalk)\]/i.test(line) ||
      /\((?:overlap|overlapping|crosstalk)\)/i.test(line);
    const cleaned = line
      .replace(/\[(?:overlap|overlapping|crosstalk)\]/gi, '')
      .replace(/\((?:overlap|overlapping|crosstalk)\)/gi, '')
      .trim();

    if (!cleaned) continue;

    const match = cleaned.match(/^(?:\[?(\d{1,2}):(\d{2})(?::(\d{2}))?\]?\s*)?([^:]{1,48}):\s*(.+)$/);
    if (match) {
      let timestampMs = fallbackMs;
      if (match[1] && match[2]) {
        const a = Number(match[1]);
        const b = Number(match[2]);
        const c = match[3] ? Number(match[3]) : null;
        timestampMs = baseOffsetMs + (c !== null ? (a * 3600 + b * 60 + c) * 1000 : (a * 60 + b) * 1000);
      }
      const rawSpeaker = match[4].trim();
      const isGeneric = /^speaker\s*\d+/i.test(rawSpeaker) || /unassigned|unknown/i.test(rawSpeaker);
      results.push({
        speakerLabel: rawSpeaker,
        timestampMs,
        text: match[5].trim(),
        overlapWarning: hasOverlap,
        confidence: isGeneric ? 'unassigned' : 'inferred',
      });
      fallbackMs = timestampMs + 8000;
    } else {
      results.push({
        speakerLabel: 'Speaker 1',
        timestampMs: fallbackMs,
        text: cleaned,
        overlapWarning: hasOverlap,
        confidence: 'unassigned',
      });
      fallbackMs += 8000;
    }
  }

  return results;
}

export function detectSilentWavBuffer(buffer: Buffer): boolean {
  if (buffer.length < 48) return true;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    return false; // Non-WAV compressed audio cannot be judged by raw PCM samples here
  }
  let offset = 12;
  let dataStart = -1;
  let dataLen = 0;
  let bitsPerSample = 16;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    if (chunkId === 'fmt ' && chunkSize >= 16 && offset + 24 <= buffer.length) {
      bitsPerSample = buffer.readUInt16LE(offset + 22);
    } else if (chunkId === 'data') {
      dataStart = offset + 8;
      dataLen = Math.min(chunkSize, buffer.length - dataStart);
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (dataStart < 0 || dataLen < 4 || bitsPerSample !== 16) return false;
  let peak = 0;
  for (let i = dataStart; i + 1 < dataStart + dataLen; i += 2) {
    const sample = Math.abs(buffer.readInt16LE(i));
    if (sample > peak) peak = sample;
    if (peak > 150) return false; // Non-silent audio threshold
  }
  return true;
}

export function chunkTranscriptForSummarization(
  lines: string[],
  maxCharsPerChunk = 18_000,
): string[] {
  if (lines.length === 0) return [];
  const chunks: string[] = [];
  let current = '';

  for (const line of lines) {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > maxCharsPerChunk && current) {
      chunks.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function buildPaginationParams(
  rawLimit: unknown,
  rawOffset: unknown,
  defaultLimit = 50,
  maxLimit = 100,
): { limit: number; offset: number } {
  const parsedLimit = Number(rawLimit);
  const parsedOffset = Number(rawOffset);
  const limit =
    Number.isFinite(parsedLimit) && parsedLimit >= 1
      ? Math.min(Math.floor(parsedLimit), maxLimit)
      : defaultLimit;
  const offset =
    Number.isFinite(parsedOffset) && parsedOffset >= 0 ? Math.floor(parsedOffset) : 0;
  return { limit, offset };
}

export function computeRetentionPurgeDate(retentionDays: number, fromMs = Date.now()): Date {
  const safeDays = Math.max(1, Math.min(3650, Math.floor(retentionDays)));
  return new Date(fromMs + safeDays * 24 * 60 * 60 * 1000);
}

export function computeBackoffDelayMs(attempt: number): number {
  const clamped = Math.max(1, Math.min(attempt, 6));
  return Math.min(30_000, 500 * Math.pow(2, clamped - 1));
}

export function computeIdempotencyKey(parts: Array<string | number | null | undefined>): string {
  return parts
    .map((p) => String(p ?? '').trim().toLowerCase().replace(/[^a-z0-9_:-]+/g, '_'))
    .join(':')
    .slice(0, 180);
}

export function sanitizeSlug(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'workspace';
}

export function shouldCompactWhiteboard(opCountSinceSnapshot: number, threshold = 40): boolean {
  return opCountSinceSnapshot >= threshold;
}

export function mergeUncertaintyFlags(
  report: ValidatedAiReport,
  unassignedSpeakerLabels: string[],
  overlapCount: number,
): ValidatedAiReport {
  const flags = new Set(report.uncertainFlags);
  if (unassignedSpeakerLabels.length > 0) {
    flags.add(
      `Speaker attribution needs review for generic label(s): ${unassignedSpeakerLabels.join(', ')}.`,
    );
  }
  if (overlapCount > 0) {
    flags.add(
      `${overlapCount} transcript segment(s) contained overlapping speech and should be verified.`,
    );
  }
  for (const d of report.decisions) {
    if (d.uncertain) {
      flags.add(`Decision needs confirmation: ${d.text.slice(0, 120)}`);
    }
  }
  for (const a of report.actionItems) {
    if (a.uncertainDeadline && a.dueDate) {
      flags.add(`Deadline needs confirmation for "${a.title.slice(0, 80)}": ${a.dueDate}`);
    }
  }
  return {
    ...report,
    uncertainFlags: Array.from(flags).slice(0, 40),
  };
}
