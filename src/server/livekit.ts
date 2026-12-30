import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import type { AppUser } from './auth.ts';
import type { RoomRole } from '../utils/meetingRoomLogic.ts';

export interface LiveKitConfig {
  url: string;
  httpUrl: string;
  apiKey: string;
  apiSecret: string;
}

export function getLiveKitConfig(): LiveKitConfig | null {
  const url = process.env['LIVEKIT_URL']?.trim() || '';
  const apiKey = process.env['LIVEKIT_API_KEY']?.trim() || '';
  const apiSecret = process.env['LIVEKIT_API_SECRET']?.trim() || '';
  if (!url || !apiKey || !apiSecret) return null;

  const httpUrl = url
    .replace(/^wss:\/\//i, 'https://')
    .replace(/^ws:\/\//i, 'http://')
    .replace(/\/+$/, '');

  return { url, httpUrl, apiKey, apiSecret };
}

export function isLiveKitConfigured(): boolean {
  return getLiveKitConfig() !== null;
}

export function createRoomServiceClient(cfg: LiveKitConfig): RoomServiceClient {
  return new RoomServiceClient(cfg.httpUrl, cfg.apiKey, cfg.apiSecret);
}

/**
 * Ensures the authoritative LiveKit SFU room exists for a verified meeting code.
 * Treats "already exists" responses idempotently.
 */
export async function ensureLiveKitRoom(
  roomCode: string,
  options: { emptyTimeoutSeconds?: number; maxParticipants?: number } = {},
): Promise<{ created: boolean; configured: boolean }> {
  const cfg = getLiveKitConfig();
  if (!cfg) return { created: false, configured: false };

  const client = createRoomServiceClient(cfg);
  try {
    await client.createRoom({
      name: roomCode,
      emptyTimeout: options.emptyTimeoutSeconds ?? 300,
      maxParticipants: options.maxParticipants ?? 100,
    });
    return { created: true, configured: true };
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err).toLowerCase();
    if (msg.includes('already exists') || msg.includes('duplicate')) {
      return { created: false, configured: true };
    }
    throw err;
  }
}

/**
 * Explicitly closes a LiveKit room when a host ends the meeting for everyone.
 * Never called on accidental host disconnects.
 */
export async function deleteLiveKitRoom(roomCode: string): Promise<boolean> {
  const cfg = getLiveKitConfig();
  if (!cfg) return false;

  const client = createRoomServiceClient(cfg);
  try {
    await client.deleteRoom(roomCode);
    return true;
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err).toLowerCase();
    if (msg.includes('not found') || msg.includes('does not exist')) {
      return false;
    }
    console.warn('Unable to delete LiveKit room:', roomCode, err);
    return false;
  }
}

/**
 * Generates a short-lived, backend-signed LiveKit room access token strictly
 * from server-verified user identity and PostgreSQL meeting role.
 */
export async function createLiveKitParticipantToken(params: {
  roomCode: string;
  user: AppUser;
  role: RoomRole;
  ttl?: string;
}): Promise<{ url: string; token: string; room: string; role: RoomRole; canModerate: boolean }> {
  const cfg = getLiveKitConfig();
  if (!cfg) {
    throw new Error('LIVEKIT_NOT_CONFIGURED');
  }

  const canModerate = params.role === 'host' || params.role === 'cohost';
  const token = new AccessToken(cfg.apiKey, cfg.apiSecret, {
    identity: params.user.id,
    name: params.user.name,
    metadata: JSON.stringify({
      role: params.role,
      title: params.user.title,
      avatarUrl: params.user.avatarUrl,
    }),
    ttl: params.ttl ?? '2h',
  });

  token.addGrant({
    roomJoin: true,
    room: params.roomCode,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    canUpdateOwnMetadata: false,
    roomAdmin: canModerate,
  });

  const jwt = await token.toJwt();
  return {
    url: cfg.url,
    token: jwt,
    room: params.roomCode,
    role: params.role,
    canModerate,
  };
}
