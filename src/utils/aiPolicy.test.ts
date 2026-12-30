import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  aiStructuredReportSchema,
  buildPaginationParams,
  chunkTranscriptForSummarization,
  computeBackoffDelayMs,
  computeIdempotencyKey,
  computeRetentionPurgeDate,
  detectSilentWavBuffer,
  evaluateTranscriptionConsent,
  mergeUncertaintyFlags,
  parseDiarizedTranscript,
  sanitizeSlug,
  shouldCompactWhiteboard,
} from './aiPolicy.ts';

function buildWavBuffer(samples: number[]): Buffer {
  const dataSize = samples.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  samples.forEach((s, i) => buf.writeInt16LE(s, 44 + i * 2));
  return buf;
}

describe('aiStructuredReportSchema', () => {
  it('validates structured report and defaults optional arrays', () => {
    const parsed = aiStructuredReportSchema.parse({
      executiveSummary: 'Reviewed launch timeline.',
      decisions: [{ text: 'Delay beta by one week', uncertain: true }],
      actionItems: [{ title: 'Update QA plan', dueDate: 'Friday', uncertainDeadline: true }],
    });
    assert.equal(parsed.executiveSummary, 'Reviewed launch timeline.');
    assert.equal(parsed.actionItems[0]?.assigneeName, 'Unassigned');
    assert.equal(parsed.actionItems[0]?.priority, 'medium');
    assert.deepEqual(parsed.pendingQuestions, []);
  });

  it('rejects empty executiveSummary', () => {
    const result = aiStructuredReportSchema.safeParse({ executiveSummary: '   ' });
    assert.equal(result.success, false);
  });
});

describe('evaluateTranscriptionConsent', () => {
  it('blocks when transcription is disabled', () => {
    const res = evaluateTranscriptionConsent({
      policy: 'host_or_all',
      transcriptionEnabled: false,
      hostConsented: true,
      activeParticipants: [],
    });
    assert.equal(res.allowed, false);
  });

  it('blocks host_or_all when host has not consented', () => {
    const res = evaluateTranscriptionConsent({
      policy: 'host_or_all',
      transcriptionEnabled: true,
      hostConsented: false,
      activeParticipants: [{ userId: 'u1', participantName: 'Alice', consented: true }],
    });
    assert.equal(res.allowed, false);
    assert.deepEqual(res.missingParticipants, ['Host']);
  });

  it('blocks all_active when any participant has not consented', () => {
    const res = evaluateTranscriptionConsent({
      policy: 'all_active',
      transcriptionEnabled: true,
      hostConsented: true,
      activeParticipants: [
        { userId: 'u1', participantName: 'Alice', consented: true },
        { userId: 'u2', participantName: 'Bob', consented: false },
      ],
    });
    assert.equal(res.allowed, false);
    assert.deepEqual(res.missingParticipants, ['Bob']);
    assert.deepEqual(res.withdrawnParticipants, ['Bob']);
  });

  it('allows all_active when everyone consents', () => {
    const res = evaluateTranscriptionConsent({
      policy: 'all_active',
      transcriptionEnabled: true,
      hostConsented: true,
      activeParticipants: [
        { userId: 'u1', participantName: 'Alice', consented: true },
        { userId: 'u2', participantName: 'Bob', consented: true },
      ],
    });
    assert.equal(res.allowed, true);
  });
});

describe('parseDiarizedTranscript', () => {
  it('parses timestamps, overlap markers, and marks generic labels unassigned', () => {
    const parsed = parseDiarizedTranscript(
      [
        '[silence]',
        '[00:12] Speaker 1: We should ship Friday.',
        '[00:25] [OVERLAP] Alex: Let us confirm QA first.',
        '[01:02:05] Speaker 2: Agreed on next step.',
      ].join('\n'),
      10_000,
    );
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0]?.speakerLabel, 'Speaker 1');
    assert.equal(parsed[0]?.confidence, 'unassigned');
    assert.equal(parsed[0]?.timestampMs, 22_000);
    assert.equal(parsed[1]?.speakerLabel, 'Alex');
    assert.equal(parsed[1]?.confidence, 'inferred');
    assert.equal(parsed[1]?.overlapWarning, true);
    assert.equal(parsed[2]?.timestampMs, 10_000 + 3725_000);
  });
});

describe('detectSilentWavBuffer', () => {
  it('detects pure silence and low noise as silent', () => {
    const silent = buildWavBuffer(Array(200).fill(0));
    assert.equal(detectSilentWavBuffer(silent), true);
  });

  it('detects audible speech samples as non-silent', () => {
    const loud = buildWavBuffer([0, 0, 1200, -1400, 300, 0]);
    assert.equal(detectSilentWavBuffer(loud), false);
  });

  it('returns false for non-WAV compressed buffers', () => {
    const webmLike = Buffer.alloc(128, 0x42);
    assert.equal(detectSilentWavBuffer(webmLike), false);
  });
});

describe('aiPolicy utilities', () => {
  it('chunks long transcripts without dropping lines', () => {
    const lines = ['Line A', 'Line B', 'Line C', 'Line D'];
    const chunks = chunkTranscriptForSummarization(lines, 14);
    assert.equal(chunks.length, 2);
    assert.equal(chunks.join('\n'), lines.join('\n'));
  });

  it('clamps pagination limits safely', () => {
    assert.deepEqual(buildPaginationParams('500', '-10', 25, 100), { limit: 100, offset: 0 });
    assert.deepEqual(buildPaginationParams('abc', '15', 25, 100), { limit: 25, offset: 15 });
  });

  it('computes retention purge date, backoff, idempotency keys, slugs, and compaction trigger', () => {
    const now = 1_700_000_000_000;
    const purge = computeRetentionPurgeDate(30, now);
    assert.equal(purge.getTime() - now, 30 * 24 * 60 * 60 * 1000);
    assert.equal(computeBackoffDelayMs(1), 500);
    assert.equal(computeBackoffDelayMs(4), 4000);
    assert.equal(computeBackoffDelayMs(20), 16000);
    assert.equal(computeIdempotencyKey(['Meeting 1', 'Chunk#2', null]), 'meeting_1:chunk_2:');
    assert.equal(sanitizeSlug('  Product & Design Team! '), 'product-design-team');
    assert.equal(sanitizeSlug('!!!'), 'workspace');
    assert.equal(shouldCompactWhiteboard(39, 40), false);
    assert.equal(shouldCompactWhiteboard(40, 40), true);
  });

  it('merges speaker, overlap, decision, and deadline uncertainty flags', () => {
    const base = aiStructuredReportSchema.parse({
      executiveSummary: 'Summary text.',
      decisions: [{ text: 'Approve budget', uncertain: true }],
      actionItems: [{ title: 'Send deck', dueDate: 'Next week', uncertainDeadline: true }],
    });
    const merged = mergeUncertaintyFlags(base, ['Speaker 1', 'Speaker 2'], 2);
    assert.equal(merged.uncertainFlags.length, 4);
    assert.ok(merged.uncertainFlags.some((f) => f.includes('Speaker 1')));
    assert.ok(merged.uncertainFlags.some((f) => f.includes('2 transcript segment')));
  });
});
