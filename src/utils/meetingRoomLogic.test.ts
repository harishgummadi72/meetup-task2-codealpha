import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canModerateRole,
  computeHostLifecycleTransition,
  createEventRateLimiter,
  normalizeConnectionQuality,
  selectPrimarySpeakerId,
} from './meetingRoomLogic.ts';

test('normalizeConnectionQuality maps LiveKit qualities cleanly', () => {
  assert.deepEqual(normalizeConnectionQuality('excellent'), { level: 4, label: 'Excellent' });
  assert.deepEqual(normalizeConnectionQuality('GOOD'), { level: 3, label: 'Good' });
  assert.deepEqual(normalizeConnectionQuality('poor'), { level: 2, label: 'Poor' });
  assert.deepEqual(normalizeConnectionQuality('lost'), { level: 1, label: 'Lost' });
  assert.deepEqual(normalizeConnectionQuality(undefined), { level: 0, label: 'Unknown' });
});

test('createEventRateLimiter enforces sliding window and clears socket keys', () => {
  const limiter = createEventRateLimiter();
  const rule = { maxEvents: 3, windowMs: 1000 };
  assert.equal(limiter.allow('s1:cursor', rule, 100), true);
  assert.equal(limiter.allow('s1:cursor', rule, 200), true);
  assert.equal(limiter.allow('s1:cursor', rule, 300), true);
  assert.equal(limiter.allow('s1:cursor', rule, 400), false);
  assert.equal(limiter.allow('s1:cursor', rule, 1150), true);
  limiter.clearPrefix('s1:');
  assert.equal(limiter.allow('s1:cursor', rule, 1160), true);
});

test('computeHostLifecycleTransition starts grace period on host drop without ending meeting', () => {
  const next = computeHostLifecycleTransition({
    hostConnected: false,
    activeCohostUserIds: [],
    activeParticipantCount: 2,
    graceExpired: false,
    explicitEnd: false,
    gracePeriodMs: 120_000,
    existingGraceUntilMs: null,
    nowMs: 1_000,
  });
  assert.equal(next.status, 'reconnecting');
  assert.equal(next.graceUntilMs, 121_000);
  assert.equal(next.shouldScheduleExpiry, true);
  assert.equal(next.shouldEndRoom, false);
});

test('computeHostLifecycleTransition promotes active co-host when host drops', () => {
  const next = computeHostLifecycleTransition({
    hostConnected: false,
    activeCohostUserIds: ['cohost-1', 'cohost-2'],
    activeParticipantCount: 3,
    graceExpired: false,
    explicitEnd: false,
    gracePeriodMs: 120_000,
    existingGraceUntilMs: 50_000,
    nowMs: 10_000,
  });
  assert.equal(next.status, 'cohost_acting');
  assert.equal(next.actingHostUserId, 'cohost-1');
  assert.equal(next.shouldCancelExpiry, true);
  assert.equal(next.shouldEndRoom, false);
});

test('computeHostLifecycleTransition cancels grace timer when host reconnects', () => {
  const next = computeHostLifecycleTransition({
    hostConnected: true,
    activeCohostUserIds: ['cohost-1'],
    activeParticipantCount: 2,
    graceExpired: false,
    explicitEnd: false,
    gracePeriodMs: 120_000,
    existingGraceUntilMs: 121_000,
    nowMs: 15_000,
  });
  assert.equal(next.status, 'present');
  assert.equal(next.graceUntilMs, null);
  assert.equal(next.actingHostUserId, null);
  assert.equal(next.shouldCancelExpiry, true);
  assert.equal(next.shouldEndRoom, false);
});

test('computeHostLifecycleTransition ends room only on explicit end or expired empty grace', () => {
  const explicit = computeHostLifecycleTransition({
    hostConnected: true,
    activeCohostUserIds: ['cohost-1'],
    activeParticipantCount: 4,
    graceExpired: false,
    explicitEnd: true,
    gracePeriodMs: 120_000,
    existingGraceUntilMs: null,
  });
  assert.equal(explicit.status, 'ended');
  assert.equal(explicit.shouldEndRoom, true);

  const expired = computeHostLifecycleTransition({
    hostConnected: false,
    activeCohostUserIds: [],
    activeParticipantCount: 1,
    graceExpired: true,
    explicitEnd: false,
    gracePeriodMs: 120_000,
    existingGraceUntilMs: 121_000,
  });
  assert.equal(expired.status, 'ended');
  assert.equal(expired.shouldEndRoom, true);
});

test('selectPrimarySpeakerId prioritizes screen share > speaker > host > first tile', () => {
  assert.equal(
    selectPrimarySpeakerId([
      { id: 'u1', role: 'host' },
      { id: 'u2', isSpeaking: true },
      { id: 'u3', isScreenSharing: true },
    ]),
    'u3',
  );
  assert.equal(
    selectPrimarySpeakerId([
      { id: 'u1', role: 'host' },
      { id: 'u2', isSpeaking: true },
    ]),
    'u2',
  );
  assert.equal(
    selectPrimarySpeakerId([
      { id: 'u1', role: 'participant' },
      { id: 'u2', role: 'host' },
    ]),
    'u2',
  );
  assert.equal(selectPrimarySpeakerId([]), null);
});

test('canModerateRole grants moderation strictly to host and cohost', () => {
  assert.equal(canModerateRole('host'), true);
  assert.equal(canModerateRole('cohost'), true);
  assert.equal(canModerateRole('participant'), false);
  assert.equal(canModerateRole(null), false);
});
