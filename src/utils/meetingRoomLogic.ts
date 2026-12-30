export type RoomRole = 'host' | 'cohost' | 'participant';

export type HostPresenceStatus = 'present' | 'reconnecting' | 'cohost_acting' | 'ended';

export interface ConnectionQualityInfo {
  level: 0 | 1 | 2 | 3 | 4;
  label: 'Unknown' | 'Lost' | 'Poor' | 'Good' | 'Excellent';
}

export function normalizeConnectionQuality(raw: string | undefined | null): ConnectionQualityInfo {
  switch ((raw || '').toLowerCase()) {
    case 'excellent':
      return { level: 4, label: 'Excellent' };
    case 'good':
      return { level: 3, label: 'Good' };
    case 'poor':
      return { level: 2, label: 'Poor' };
    case 'lost':
      return { level: 1, label: 'Lost' };
    default:
      return { level: 0, label: 'Unknown' };
  }
}

export interface RateLimitRule {
  maxEvents: number;
  windowMs: number;
}

export function createEventRateLimiter() {
  const buckets = new Map<string, number[]>();

  return {
    allow(key: string, rule: RateLimitRule, nowMs = Date.now()): boolean {
      const cutoff = nowMs - rule.windowMs;
      const existing = buckets.get(key) ?? [];
      const fresh = existing.filter((ts) => ts > cutoff);
      if (fresh.length >= rule.maxEvents) {
        buckets.set(key, fresh);
        return false;
      }
      fresh.push(nowMs);
      buckets.set(key, fresh);
      return true;
    },
    clearPrefix(prefix: string): void {
      for (const k of buckets.keys()) {
        if (k.startsWith(prefix)) buckets.delete(k);
      }
    },
  };
}

export interface HostLifecycleSnapshot {
  status: HostPresenceStatus;
  graceUntilMs: number | null;
  actingHostUserId: string | null;
  shouldScheduleExpiry: boolean;
  shouldCancelExpiry: boolean;
  shouldEndRoom: boolean;
}

/**
 * Pure state machine deciding how an active room responds to host / co-host
 * socket presence changes without abruptly terminating active meetings.
 */
export function computeHostLifecycleTransition(params: {
  hostConnected: boolean;
  activeCohostUserIds: string[];
  activeParticipantCount: number;
  graceExpired: boolean;
  explicitEnd: boolean;
  gracePeriodMs: number;
  existingGraceUntilMs: number | null;
  nowMs?: number;
}): HostLifecycleSnapshot {
  const nowMs = params.nowMs ?? Date.now();

  if (params.explicitEnd) {
    return {
      status: 'ended',
      graceUntilMs: null,
      actingHostUserId: null,
      shouldScheduleExpiry: false,
      shouldCancelExpiry: true,
      shouldEndRoom: true,
    };
  }

  if (params.hostConnected) {
    return {
      status: 'present',
      graceUntilMs: null,
      actingHostUserId: null,
      shouldScheduleExpiry: false,
      shouldCancelExpiry: true,
      shouldEndRoom: false,
    };
  }

  // Host is disconnected: if any co-host is online, hand acting moderation immediately
  if (params.activeCohostUserIds.length > 0) {
    return {
      status: 'cohost_acting',
      graceUntilMs: null,
      actingHostUserId: params.activeCohostUserIds[0],
      shouldScheduleExpiry: false,
      shouldCancelExpiry: true,
      shouldEndRoom: false,
    };
  }

  // If the grace period expired with no host and no active co-host, end gracefully only if no host/cohost rejoined
  if (params.graceExpired) {
    return {
      status: 'ended',
      graceUntilMs: null,
      actingHostUserId: null,
      shouldScheduleExpiry: false,
      shouldCancelExpiry: false,
      shouldEndRoom: true,
    };
  }

  // No active participants at all: still allow grace window so host refreshes never kill a meeting
  const graceUntilMs = params.existingGraceUntilMs ?? nowMs + Math.max(5000, params.gracePeriodMs);
  return {
    status: 'reconnecting',
    graceUntilMs,
    actingHostUserId: null,
    shouldScheduleExpiry: params.existingGraceUntilMs === null,
    shouldCancelExpiry: false,
    shouldEndRoom: false,
  };
}

/**
 * Selects the dominant tile ID for Speaker View priority:
 * 1) Active screen sharer
 * 2) Active speaker
 * 3) Host
 * 4) First available tile
 */
export function selectPrimarySpeakerId(
  tiles: Array<{
    id: string;
    isScreenSharing?: boolean;
    isSpeaking?: boolean;
    role?: RoomRole;
  }>,
): string | null {
  if (tiles.length === 0) return null;
  const screenSharer = tiles.find((t) => t.isScreenSharing);
  if (screenSharer) return screenSharer.id;
  const speaker = tiles.find((t) => t.isSpeaking);
  if (speaker) return speaker.id;
  const host = tiles.find((t) => t.role === 'host');
  if (host) return host.id;
  return tiles[0].id;
}

export function canModerateRole(role: RoomRole | null | undefined): boolean {
  return role === 'host' || role === 'cohost';
}
