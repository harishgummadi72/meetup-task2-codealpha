import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyWhiteboardOps,
  buildMeetingReportMarkdown,
  canAccessAdmin,
  evaluatePasswordStrength,
  formatDuration,
  formatFileSize,
  formatTimestampMs,
  generateMeetingCode,
  isValidMeetingCode,
  normalizeMeetingCode,
  parseTranscriptLines,
  validateUploadMeta,
} from './meetupLogic';

test('generateMeetingCode produces formatted 3-4-3 code', () => {
  const code = generateMeetingCode(() => 0.1);
  assert.match(code, /^[A-Z0-9]{3}-[A-Z0-9]{4}-[A-Z0-9]{3}$/);
  assert.equal(isValidMeetingCode(code), true);
  assert.equal(normalizeMeetingCode('  abc-1234-xyz! '), 'ABC-1234-XYZ');
});

test('formatDuration and formatTimestampMs format elapsed time cleanly', () => {
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(65), '01:05');
  assert.equal(formatDuration(3661), '1:01:01');
  assert.equal(formatTimestampMs(90500), '01:30');
});

test('formatFileSize renders B, KB, and MB units', () => {
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatFileSize(5 * 1024 * 1024), '5.0 MB');
});

test('validateUploadMeta permits safe extensions and enforces 20MB limit', () => {
  assert.equal(validateUploadMeta('roadmap.pdf', 1024).ok, true);
  assert.equal(validateUploadMeta('script.exe', 1024).ok, false);
  assert.equal(validateUploadMeta('empty.txt', 0).ok, false);
  assert.equal(validateUploadMeta('huge.pdf', 25 * 1024 * 1024).ok, false);
});

test('applyWhiteboardOps is idempotent across duplicate opIds and handles updates/deletes/clear', () => {
  const items = applyWhiteboardOps([
    {
      opId: 'op-1',
      type: 'create',
      payload: { id: 'item-1', kind: 'sticky', color: '#CFFF74', size: 2, x: 10, y: 20, text: 'Idea' },
    },
    {
      opId: 'op-1',
      type: 'create',
      payload: { id: 'item-1', kind: 'sticky', color: '#FFFFFF', size: 2, x: 99, y: 99, text: 'Dup' },
    },
    {
      opId: 'op-2',
      type: 'update',
      payload: { id: 'item-1', text: 'Updated Idea' },
    },
    {
      opId: 'op-3',
      type: 'create',
      payload: { id: 'item-2', kind: 'rect', color: '#F5F6EF', size: 2, x: 50, y: 60, x2: 120, y2: 140 },
    },
    {
      opId: 'op-4',
      type: 'delete',
      payload: { id: 'item-2' },
    },
  ]);

  assert.equal(items.length, 1);
  assert.equal(items[0].text, 'Updated Idea');
  assert.equal(items[0].x, 10);

  const cleared = applyWhiteboardOps([
    { opId: 'c1', type: 'create', payload: { id: 'a', kind: 'rect', color: '#fff', size: 2, x: 0, y: 0 } },
    { opId: 'c2', type: 'clear', payload: {} },
  ]);
  assert.equal(cleared.length, 0);
});

test('parseTranscriptLines parses timestamps and speaker attributions accurately', () => {
  const parsed = parseTranscriptLines(
    '[00:10] Maya Lin: Let us review Q3 rollout.\n[00:45] Daniel Okafor: Audio latency is under 120ms.\nUnattributed quick note',
  );
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].speakerLabel, 'Maya Lin');
  assert.equal(parsed[0].timestampMs, 10000);
  assert.equal(parsed[1].timestampMs, 45000);
  assert.equal(parsed[2].speakerLabel, 'Speaker 1 (Unassigned)');
});

test('evaluatePasswordStrength and canAccessAdmin behave accurately', () => {
  assert.equal(evaluatePasswordStrength('short').valid, false);
  assert.equal(evaluatePasswordStrength('StrongPass!2026').label, 'Strong');
  assert.equal(canAccessAdmin('admin'), true);
  assert.equal(canAccessAdmin('host'), false);
});

test('buildMeetingReportMarkdown marks uncertain decisions and deadlines', () => {
  const md = buildMeetingReportMarkdown({
    title: 'Design Sync',
    date: '2026-12-29',
    durationMinutes: 45,
    participants: ['Maya Lin', 'Daniel Okafor'],
    executiveSummary: 'Aligned on dark theme.',
    discussionPoints: ['Contrast check'],
    decisions: [{ text: 'Ship olive surface', uncertain: true, owner: 'Priya' }],
    actionItems: [
      {
        title: 'Run audit',
        assigneeName: 'Daniel',
        dueDate: 'Friday',
        uncertainDeadline: true,
        status: 'open',
      },
    ],
    pendingQuestions: ['Turnkey TURN server region?'],
    followUps: ['Reconnect Monday'],
  });
  assert.match(md, /\[Needs Review\]/);
  assert.match(md, /Needs Review/);
  assert.match(md, /Design Sync/);
});
