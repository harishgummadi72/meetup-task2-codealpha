import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ConnectionQuality,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  type RemoteParticipant,
  type RemoteTrack,
} from 'livekit-client';
import {
  Copy,
  Hand,
  LayoutGrid,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  PenTool,
  PhoneOff,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  UserCheck,
  Users,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import { ApiError, apiFetch, connectSocket } from '../lib/api';
import { ThemeToggle } from './ThemeToggle';
import type {
  ChatMessage,
  ConsentGateStatus,
  ConsentRecord,
  HostStatusPayload,
  MeetingParticipant,
  MeetingRecord,
  RoomPeer,
  RoomRole,
  TranscriptSegment,
  UserProfile,
  WhiteboardRecord,
} from '../types/meetup';
import { formatDuration } from '../utils/meetupLogic';
import {
  canModerateRole,
  normalizeConnectionQuality,
  selectPrimarySpeakerId,
  type ConnectionQualityInfo,
} from '../utils/meetingRoomLogic';
import { UserAvatar } from './BrandMark';
import { WhiteboardCanvas } from './WhiteboardCanvas';

interface LiveKitTile {
  identity: string;
  name: string;
  role: RoomRole;
  videoTrack: RemoteTrack | null;
  audioTrack: RemoteTrack | null;
  screenTrack: RemoteTrack | null;
  isSpeaking: boolean;
  micOn: boolean;
  camOn: boolean;
  quality: ConnectionQualityInfo;
}

function parseParticipantRole(metadata: string | undefined): RoomRole {
  if (!metadata) return 'participant';
  try {
    const parsed = JSON.parse(metadata) as { role?: string };
    if (parsed.role === 'host' || parsed.role === 'cohost') return parsed.role;
  } catch {
    // ignore malformed metadata
  }
  return 'participant';
}

function mapQuality(q: ConnectionQuality | undefined): ConnectionQualityInfo {
  if (q === ConnectionQuality.Excellent) return normalizeConnectionQuality('excellent');
  if (q === ConnectionQuality.Good) return normalizeConnectionQuality('good');
  if (q === ConnectionQuality.Poor) return normalizeConnectionQuality('poor');
  if (q === ConnectionQuality.Lost) return normalizeConnectionQuality('lost');
  return normalizeConnectionQuality('unknown');
}

function buildLiveKitTiles(room: Room): LiveKitTile[] {
  return Array.from(room.remoteParticipants.values()).map((participant: RemoteParticipant) => {
    const camPub = participant.getTrackPublication(Track.Source.Camera);
    const micPub = participant.getTrackPublication(Track.Source.Microphone);
    const screenPub = participant.getTrackPublication(Track.Source.ScreenShare);
    const videoTrack = camPub?.isSubscribed && !camPub.isMuted ? (camPub.track ?? null) : null;
    const audioTrack = micPub?.isSubscribed && !micPub.isMuted ? (micPub.track ?? null) : null;
    const screenTrack = screenPub?.isSubscribed && !screenPub.isMuted ? (screenPub.track ?? null) : null;
    return {
      identity: participant.identity,
      name: participant.name || participant.identity,
      role: parseParticipantRole(participant.metadata),
      videoTrack,
      audioTrack,
      screenTrack,
      isSpeaking: participant.isSpeaking,
      micOn: Boolean(micPub && !micPub.isMuted),
      camOn: Boolean(videoTrack),
      quality: mapQuality(participant.connectionQuality),
    };
  });
}

function ConnectionQualityBars({
  quality,
  onLime = false,
}: {
  quality: ConnectionQualityInfo;
  onLime?: boolean;
}) {
  const color = onLime
    ? quality.level >= 3
      ? 'bg-[var(--fg)]'
      : quality.level === 2
        ? 'bg-[var(--fg)]/75'
        : quality.level === 1
          ? 'bg-[var(--fg)]/50'
          : 'bg-[var(--fg)]/30'
    : quality.level >= 3
      ? 'bg-[#CFFF74]'
      : quality.level === 2
        ? 'bg-[#CFFF74]/70'
        : quality.level === 1
          ? 'bg-[#CFFF74]/45'
          : 'bg-[#CFFF74]/25';
  const inactive = onLime ? 'bg-[var(--fg)]/20' : 'bg-[#CFFF74]/20';
  return (
    <span
      className="inline-flex items-end gap-[2px] h-3"
      title={`Connection quality: ${quality.label}`}
      aria-label={`Connection quality: ${quality.label}`}
    >
      {[1, 2, 3, 4].map((bar) => (
        <span
          key={bar}
          className={`w-[2.5px] rounded-xs ${bar <= quality.level ? color : inactive}`}
          style={{ height: `${bar * 25}%` }}
        />
      ))}
    </span>
  );
}

export function MeetingRoom({
  code,
  user,
  onExit,
  onOpenAiNotes,
  notify,
}: {
  code: string;
  user: UserProfile;
  onExit: () => void;
  onOpenAiNotes: (meetingId: string) => void;
  notify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [meeting, setMeeting] = useState<MeetingRecord | null>(null);
  const [myRole, setMyRole] = useState<RoomRole>('participant');
  const [participants, setParticipants] = useState<MeetingParticipant[]>([]);
  const [livePeers, setLivePeers] = useState<RoomPeer[]>([]);
  const [hostStatus, setHostStatus] = useState<HostStatusPayload | null>(null);
  const [graceRemainingSec, setGraceRemainingSec] = useState<number | null>(null);
  const [meetingEndedReason, setMeetingEndedReason] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [typingUsers, setTypingUsers] = useState<Map<string, string>>(new Map());
  const [consents, setConsents] = useState<ConsentRecord[]>([]);
  const [consentStatus, setConsentStatus] = useState<ConsentGateStatus | null>(null);
  const [liveSnippets, setLiveSnippets] = useState<
    Array<{ id: string; speakerLabel: string; text: string; isPartial?: boolean; overlapWarning?: boolean }>
  >([]);
  const [liveCaptureOn, setLiveCaptureOn] = useState(false);
  const [liveCaptureBusy, setLiveCaptureBusy] = useState(false);
  const [roomBoards, setRoomBoards] = useState<WhiteboardRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [handRaised, setHandRaised] = useState(false);
  const [localSpeaking, setLocalSpeaking] = useState(false);
  const [localQuality, setLocalQuality] = useState<ConnectionQualityInfo>(
    normalizeConnectionQuality('unknown'),
  );

  const [activeTab, setActiveTab] = useState<'video' | 'whiteboard'>('video');
  const [layoutMode, setLayoutMode] = useState<'gallery' | 'speaker'>('gallery');
  const [sidePanel, setSidePanel] = useState<'chat' | 'people' | 'ai' | null>(() =>
    typeof window !== 'undefined' && window.innerWidth < 1024 ? null : 'chat',
  );
  const [showDevices, setShowDevices] = useState(false);

  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [videoInputs, setVideoInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState('');
  const [selectedCamId, setSelectedCamId] = useState('');
  const [selectedSpeakerId, setSelectedSpeakerId] = useState('');

  const [chatInput, setChatInput] = useState('');
  const [quickTranscript, setQuickTranscript] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [connectionState, setConnectionState] = useState<
    'connecting' | 'connected' | 'reconnecting' | 'offline'
  >('connecting');
  const [livekitState, setLivekitState] = useState<
    'idle' | 'connecting' | 'connected' | 'reconnecting' | 'unconfigured' | 'error'
  >('idle');
  const [livekitNote, setLivekitNote] = useState('');
  const [livekitAttempt, setLivekitAttempt] = useState(0);
  const [lkTiles, setLkTiles] = useState<LiveKitTile[]>([]);
  const [localMediaNote, setLocalMediaNote] = useState('');
  const [roleBusyId, setRoleBusyId] = useState<string | null>(null);
  const [camBusy, setCamBusy] = useState(false);
  const [micBusy, setMicBusy] = useState(false);
  const [localStreamVersion, setLocalStreamVersion] = useState(0);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const socketRef = useRef<Awaited<ReturnType<typeof connectSocket>>>(null);
  const livekitRoomRef = useRef<Room | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const micOnRef = useRef(false);
  const camOnRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const captureStreamRef = useRef<MediaStream | null>(null);
  const captureChunkIndexRef = useRef(0);
  const captureStartMsRef = useRef(0);
  const captureTimerRef = useRef<number | null>(null);
  const captureActiveRef = useRef(false);

  useEffect(() => {
    micOnRef.current = micOn;
  }, [micOn]);

  useEffect(() => {
    camOnRef.current = camOn;
  }, [camOn]);

  // Enumerate local audio/video devices (updates automatically on plug/unplug)
  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices.filter((d) => d.kind === 'audioinput');
      const cams = devices.filter((d) => d.kind === 'videoinput');
      const spks = devices.filter((d) => d.kind === 'audiooutput');
      setAudioInputs(mics);
      setVideoInputs(cams);
      setAudioOutputs(spks);
      setSelectedMicId((prev) => prev || mics[0]?.deviceId || '');
      setSelectedCamId((prev) => prev || cams[0]?.deviceId || '');
      setSelectedSpeakerId((prev) => prev || spks[0]?.deviceId || '');
    } catch {
      // Ignore enumeration errors in restricted contexts
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', refreshDevices);
    };
  }, [refreshDevices]);

  // Elapsed meeting timer
  useEffect(() => {
    const timer = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Host reconnection grace countdown
  useEffect(() => {
    if (!hostStatus || hostStatus.status !== 'reconnecting' || !hostStatus.graceUntilMs) {
      setGraceRemainingSec(null);
      return;
    }
    const update = () => {
      const remaining = Math.max(0, Math.ceil((hostStatus.graceUntilMs! - Date.now()) / 1000));
      setGraceRemainingSec(remaining);
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [hostStatus]);

  // Always attach active local camera stream whenever <video> mounts/updates
  useEffect(() => {
    const videoEl = localVideoRef.current;
    if (!videoEl) return;
    const stream = localStreamRef.current;
    const hasLiveVideo = Boolean(stream && stream.getVideoTracks().some((t) => t.readyState === 'live'));
    if (camOn && stream && hasLiveVideo) {
      if (videoEl.srcObject !== stream) {
        videoEl.srcObject = stream;
      }
      videoEl.play().catch(() => {});
    } else if (videoEl.srcObject) {
      videoEl.srcObject = null;
    }
  }, [camOn, activeTab, layoutMode, localStreamVersion]);

  // Attach active local screen-share preview
  useEffect(() => {
    const screenEl = screenVideoRef.current;
    if (!screenEl) return;
    const stream = screenStreamRef.current;
    if (screenSharing && stream) {
      if (screenEl.srcObject !== stream) {
        screenEl.srcObject = stream;
      }
      screenEl.play().catch(() => {});
    } else if (screenEl.srcObject) {
      screenEl.srcObject = null;
    }
  }, [screenSharing, activeTab, layoutMode]);

  // Join meeting first so membership validation passes, then fetch room details
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setMeetingEndedReason(null);

    apiFetch<{ meeting: MeetingRecord; role?: RoomRole }>(
      `/api/meetings/${encodeURIComponent(code)}/join`,
      { method: 'POST' },
    )
      .then((joinRes) => {
        if (joinRes.role) setMyRole(joinRes.role);
        return apiFetch<{
          meeting: MeetingRecord;
          participants: MeetingParticipant[];
          consents: ConsentRecord[];
          messages: ChatMessage[];
          whiteboards: WhiteboardRecord[];
          hostStatus: HostStatusPayload | null;
        }>(`/api/meetings/${encodeURIComponent(code)}`);
      })
      .then((res) => {
        if (!active) return;
        setMeeting(res.meeting);
        setParticipants(res.participants);
        setConsents(res.consents);
        setMessages(res.messages);
        setRoomBoards(res.whiteboards);
        if (res.hostStatus) setHostStatus(res.hostStatus);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to enter meeting room.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [code]);

  // LiveKit SFU connection (sole multi-user audio/video/screen transport)
  useEffect(() => {
    if (!meeting || meetingEndedReason) return;
    let active = true;
    let room: Room | null = null;

    setLivekitState('connecting');
    setLivekitNote('');

    apiFetch<{ livekitConfigured?: boolean }>('/api/system/capabilities')
      .then((caps) => {
        if (!active) return null;
        if (!caps.livekitConfigured) {
          setLivekitState('unconfigured');
          setLivekitNote(
            'Multi-user audio/video requires LiveKit SFU credentials (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET). Local camera preview, device selection, chat, co-host controls, whiteboard, consent, and AI notes are active.',
          );
          return null;
        }
        return apiFetch<{
          url: string;
          token: string;
          room: string;
          role: RoomRole;
          canModerate: boolean;
        }>(`/api/meetings/${encodeURIComponent(meeting.code)}/livekit-token`, { method: 'POST' });
      })
      .then(async (payload) => {
        if (!active || !payload) return;
        setMyRole(payload.role);
        room = new Room({
          adaptiveStream: true,
          dynacast: true,
          videoCaptureDefaults: {
            resolution: VideoPresets.h720.resolution,
            ...(selectedCamId ? { deviceId: selectedCamId } : {}),
          },
          audioCaptureDefaults: {
            ...(selectedMicId ? { deviceId: selectedMicId } : {}),
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });

        const sync = () => {
          if (!active || !room) return;
          setLkTiles(buildLiveKitTiles(room));
          setLocalSpeaking(room.localParticipant.isSpeaking);
          setLocalQuality(mapQuality(room.localParticipant.connectionQuality));
        };

        room.on(RoomEvent.TrackSubscribed, sync);
        room.on(RoomEvent.TrackUnsubscribed, sync);
        room.on(RoomEvent.TrackMuted, sync);
        room.on(RoomEvent.TrackUnmuted, sync);
        room.on(RoomEvent.ParticipantConnected, (p) => {
          sync();
          notify(`${p.name || 'A participant'} joined the media room.`, 'info');
        });
        room.on(RoomEvent.ParticipantDisconnected, (p) => {
          sync();
          notify(`${p.name || 'A participant'} left the media room.`, 'info');
        });
        room.on(RoomEvent.ActiveSpeakersChanged, sync);
        room.on(RoomEvent.ConnectionQualityChanged, sync);
        room.on(RoomEvent.ParticipantMetadataChanged, sync);
        room.on(RoomEvent.Reconnecting, () => {
          if (active) setLivekitState('reconnecting');
        });
        room.on(RoomEvent.Reconnected, () => {
          if (active) {
            setLivekitState('connected');
            setLivekitNote('');
            sync();
            notify('Reconnected to LiveKit SFU.', 'success');
          }
        });
        room.on(RoomEvent.Disconnected, () => {
          if (active) {
            setLivekitState('error');
            setLkTiles([]);
            setLivekitNote('Disconnected from LiveKit SFU. Click Reconnect to restore audio and video.');
          }
        });

        await room.connect(payload.url, payload.token);
        if (!active) {
          room.removeAllListeners();
          room.disconnect();
          return;
        }
        livekitRoomRef.current = room;
        setLivekitState('connected');
        sync();
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && (err.status === 503 || err.code === 'LIVEKIT_NOT_CONFIGURED')) {
          setLivekitState('unconfigured');
          setLivekitNote(
            'Multi-user audio/video requires LiveKit SFU credentials (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET). Local camera preview, device selection, chat, co-host controls, whiteboard, consent, and AI notes are active.',
          );
          return;
        }
        setLivekitState('error');
        setLivekitNote(err instanceof Error ? err.message : 'Unable to connect to LiveKit SFU.');
      });

    return () => {
      active = false;
      if (room) {
        room.removeAllListeners();
        room.disconnect();
      }
      if (livekitRoomRef.current === room) {
        livekitRoomRef.current = null;
      }
      setLkTiles([]);
    };
    // Reconnect strictly when meeting code, ended state, or explicit retry changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meeting?.code, meetingEndedReason, livekitAttempt]);

  // Socket.IO strictly for application-level real-time events
  useEffect(() => {
    if (!meeting) return;
    let active = true;
    let cleanup: (() => void) | undefined;

    connectSocket().then((sock) => {
      if (!sock || !active) return;
      socketRef.current = sock;
      setConnectionState(sock.connected ? 'connected' : 'connecting');

      const onConnect = () => {
        setConnectionState('connected');
        sock.emit('room:join', {
          code: meeting.code,
          micOn: micOnRef.current,
          camOn: camOnRef.current,
        });
      };
      const onDisconnect = () => setConnectionState('offline');
      const onReconnectAttempt = () => setConnectionState('reconnecting');

      let refreshingRoster = false;
      const knownParticipantUserIds = new Set<string>(participants.map((p) => p.userId).filter(Boolean) as string[]);

      const refreshParticipantsRoster = () => {
        if (refreshingRoster) return;
        refreshingRoster = true;
        apiFetch<{ participants: MeetingParticipant[] }>(`/api/meetings/${encodeURIComponent(meeting.code)}`)
          .then((res) => {
            if (!active) return;
            setParticipants(res.participants);
            res.participants.forEach((p) => {
              if (p.userId) knownParticipantUserIds.add(p.userId);
            });
          })
          .catch(() => {})
          .finally(() => {
            refreshingRoster = false;
          });
      };

      const onPresence = (payload: { peers: RoomPeer[] }) => {
        setLivePeers(payload.peers);
        const me = payload.peers.find((p) => p.userId === user.id);
        if (me) setMyRole(me.role);
        if (payload.peers.some((p) => p.userId && !knownParticipantUserIds.has(p.userId))) {
          refreshParticipantsRoster();
        }
      };

      const onPeerJoined = (peer: RoomPeer) => {
        if (peer?.userId && !knownParticipantUserIds.has(peer.userId)) {
          refreshParticipantsRoster();
        }
      };

      const onHostStatus = (payload: HostStatusPayload) => {
        setHostStatus(payload);
      };

      const onRoleUpdated = (payload: { userId: string; role: RoomRole }) => {
        setParticipants((prev) =>
          prev.map((p) => (p.userId === payload.userId ? { ...p, role: payload.role } : p)),
        );
        setLivePeers((prev) =>
          prev.map((p) => (p.userId === payload.userId ? { ...p, role: payload.role } : p)),
        );
        if (payload.userId === user.id) {
          setMyRole(payload.role);
          notify(
            payload.role === 'cohost'
              ? 'You have been promoted to co-host.'
              : 'Your role was updated to participant.',
            'info',
          );
        }
      };

      const onMeetingEnded = (payload: { reason?: string }) => {
        setMeeting((prev) => (prev ? { ...prev, status: 'ended' } : prev));
        setMeetingEndedReason(
          payload.reason === 'grace_expired'
            ? 'The host disconnected and the reconnection grace window expired.'
            : 'The host ended this meeting for all participants.',
        );
        livekitRoomRef.current?.disconnect();
        livekitRoomRef.current = null;
        localStreamRef.current?.getTracks().forEach((t) => t.stop());
        screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      };

      const onTyping = (payload: { userId: string; userName: string; typing: boolean }) => {
        if (payload.userId === user.id) return;
        setTypingUsers((prev) => {
          const next = new Map(prev);
          if (payload.typing) next.set(payload.userId, payload.userName);
          else next.delete(payload.userId);
          return next;
        });
      };

      const onRoomError = (payload: { error?: string }) => {
        if (payload?.error) notify(payload.error, 'error');
      };

      const onChat = (msg: ChatMessage) => {
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      };

      const onConsent = (
        payload:
          | ConsentRecord
          | { consent?: ConsentRecord; consentStatus?: ConsentGateStatus },
      ) => {
        const record =
          payload && typeof payload === 'object' && 'consent' in payload
            ? payload.consent
            : (payload as ConsentRecord | undefined);
        const gate =
          payload && typeof payload === 'object' && 'consentStatus' in payload
            ? payload.consentStatus
            : undefined;
        if (record && record.participantName) {
          setConsents((prev) => {
            const rest = prev.filter((item) => item.participantName !== record.participantName);
            return [...rest, record];
          });
        }
        if (gate) {
          setConsentStatus(gate);
          if (!gate.allowed && captureActiveRef.current) {
            stopLiveCapture();
            notify('Live transcription paused because required consent is no longer active.', 'info');
          }
        }
      };

      const onTranscriptEvent = (payload: { segments?: TranscriptSegment[] }, isPartial: boolean) => {
        if (!Array.isArray(payload?.segments) || payload.segments.length === 0) return;
        setLiveSnippets((prev) => {
          const incoming = payload.segments!.map((s) => ({
            id: s.id || `${Date.now()}-${Math.random()}`,
            speakerLabel: s.speakerLabel || 'Speaker 1',
            text: s.text,
            isPartial,
            overlapWarning: Boolean(s.overlapWarning),
          }));
          const merged = [...prev];
          for (const item of incoming) {
            if (!merged.some((m) => m.id === item.id)) {
              merged.push(item);
            }
          }
          return merged.slice(-8);
        });
      };
      const onTranscriptPartial = (payload: { segments?: TranscriptSegment[] }) =>
        onTranscriptEvent(payload, true);
      const onTranscriptSegments = (payload: { segments?: TranscriptSegment[] }) =>
        onTranscriptEvent(payload, false);

      const onMeetingUpdated = (patch: Partial<MeetingRecord>) => {
        setMeeting((prev) => (prev ? { ...prev, ...patch } : prev));
        if (patch.transcriptionEnabled === false && captureActiveRef.current) {
          stopLiveCapture();
        }
      };

      sock.on('connect', onConnect);
      sock.on('disconnect', onDisconnect);
      sock.io.on('reconnect_attempt', onReconnectAttempt);
      sock.on('room:presence', onPresence);
      sock.on('room:peer-joined', onPeerJoined);
      sock.on('meeting:host-status', onHostStatus);
      sock.on('room:role-updated', onRoleUpdated);
      sock.on('meeting:ended', onMeetingEnded);
      sock.on('room:chat-typing', onTyping);
      sock.on('room:error', onRoomError);
      sock.on('chat:message', onChat);
      sock.on('consent:updated', onConsent);
      sock.on('transcript:partial', onTranscriptPartial);
      sock.on('transcript:segments', onTranscriptSegments);
      sock.on('meeting:updated', onMeetingUpdated);

      if (sock.connected) {
        onConnect();
      }

      cleanup = () => {
        sock.emit('room:leave', { code: meeting.code });
        sock.off('connect', onConnect);
        sock.off('disconnect', onDisconnect);
        sock.io.off('reconnect_attempt', onReconnectAttempt);
        sock.off('room:presence', onPresence);
        sock.off('room:peer-joined', onPeerJoined);
        sock.off('meeting:host-status', onHostStatus);
        sock.off('room:role-updated', onRoleUpdated);
        sock.off('meeting:ended', onMeetingEnded);
        sock.off('room:chat-typing', onTyping);
        sock.off('room:error', onRoomError);
        sock.off('chat:message', onChat);
        sock.off('consent:updated', onConsent);
        sock.off('transcript:partial', onTranscriptPartial);
        sock.off('transcript:segments', onTranscriptSegments);
        sock.off('meeting:updated', onMeetingUpdated);
        if (socketRef.current === sock) {
          socketRef.current = null;
        }
      };
    });

    return () => {
      active = false;
      cleanup?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meeting?.code, user.id]);

  // Cleanup local media tracks, live audio capture & LiveKit session on unmount
  useEffect(() => {
    return () => {
      captureActiveRef.current = false;
      if (captureTimerRef.current) window.clearTimeout(captureTimerRef.current);
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // Ignore teardown error
        }
      }
      captureStreamRef.current?.getTracks().forEach((t) => t.stop());
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
      livekitRoomRef.current?.removeAllListeners();
      livekitRoomRef.current?.disconnect();
      livekitRoomRef.current = null;
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function broadcastMediaState(next: {
    micOn?: boolean;
    camOn?: boolean;
    screenSharing?: boolean;
    handRaised?: boolean;
  }) {
    if (!meeting) return;
    const sock = await connectSocket();
    sock?.emit('room:media-state', { code: meeting.code, ...next });
  }

  function describeMediaError(err: unknown, device: 'camera' | 'microphone'): string {
    const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
    const label = device === 'camera' ? 'Camera' : 'Microphone';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return `${label} permission is blocked. Allow ${device} access in your browser address bar, then try again. In an embedded preview, open the app directly in its own browser tab.`;
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return `No ${device} was detected on this device. Connect a ${device} or pick another device in Device settings.`;
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return `${label} is already in use by another app or browser tab. Close other video apps and retry.`;
    }
    if (name === 'SecurityError') {
      return `${label} access requires a secure HTTPS connection and browser permission.`;
    }
    if (name === 'OverconstrainedError') {
      return `The selected ${device} does not support the requested settings. Try choosing another device.`;
    }
    if (err instanceof Error && err.message) {
      return `${label} could not start: ${err.message}`;
    }
    return `${label} is unavailable right now — showing studio avatar tile.`;
  }

  async function toggleMic() {
    if (micBusy) return;
    const next = !micOn;
    const lkRoom = livekitRoomRef.current;
    if (lkRoom && livekitState === 'connected') {
      setMicBusy(true);
      try {
        await lkRoom.localParticipant.setMicrophoneEnabled(next);
        setLocalMediaNote('');
        setMicOn(next);
        void broadcastMediaState({ micOn: next });
        void refreshDevices();
      } catch (err) {
        setLocalMediaNote(describeMediaError(err, 'microphone'));
        notify('Microphone access unavailable. You can still use camera, chat, and AI notes.', 'info');
        setMicOn(false);
        void broadcastMediaState({ micOn: false });
      } finally {
        setMicBusy(false);
      }
      return;
    }

    if (next) {
      if (!navigator.mediaDevices?.getUserMedia) {
        setLocalMediaNote('Microphone access is not supported in this browser context. Use HTTPS in a modern browser.');
        notify('Microphone API unavailable in this browser.', 'error');
        return;
      }
      const existingAudio = localStreamRef.current?.getAudioTracks().find((t) => t.readyState === 'live');
      if (existingAudio) {
        existingAudio.enabled = true;
      } else {
        setMicBusy(true);
        try {
          const audioStream = await navigator.mediaDevices.getUserMedia({
            audio: selectedMicId ? { deviceId: { exact: selectedMicId } } : true,
            video: false,
          });
          const audioTrack = audioStream.getAudioTracks()[0];
          if (!localStreamRef.current) localStreamRef.current = new MediaStream();
          localStreamRef.current.getAudioTracks().forEach((t) => {
            t.stop();
            localStreamRef.current!.removeTrack(t);
          });
          if (audioTrack) localStreamRef.current.addTrack(audioTrack);
          setLocalMediaNote('');
          setLocalStreamVersion((v) => v + 1);
          void refreshDevices();
        } catch (err) {
          setLocalMediaNote(describeMediaError(err, 'microphone'));
          notify('Microphone access unavailable. You can still use camera, chat, and AI notes.', 'info');
          setMicOn(false);
          void broadcastMediaState({ micOn: false });
          return;
        } finally {
          setMicBusy(false);
        }
      }
    } else if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = false;
      });
    }
    setMicOn(next);
    void broadcastMediaState({ micOn: next });
  }

  async function toggleCam() {
    if (camBusy) return;
    const next = !camOn;
    const lkRoom = livekitRoomRef.current;

    if (lkRoom && livekitState === 'connected') {
      setCamBusy(true);
      try {
        await lkRoom.localParticipant.setCameraEnabled(next);
        const pub = lkRoom.localParticipant.getTrackPublication(Track.Source.Camera);
        const track = next ? pub?.track?.mediaStreamTrack : null;
        if (!localStreamRef.current) localStreamRef.current = new MediaStream();
        localStreamRef.current.getVideoTracks().forEach((t) => {
          localStreamRef.current!.removeTrack(t);
        });
        if (track) {
          localStreamRef.current.addTrack(track);
          setActiveTab('video');
        }
        setLocalMediaNote('');
        setCamOn(next);
        setLocalStreamVersion((v) => v + 1);
        void broadcastMediaState({ camOn: next });
        void refreshDevices();
      } catch (err) {
        setLocalMediaNote(describeMediaError(err, 'camera'));
        notify('Unable to turn on camera — check browser permissions or device availability.', 'error');
        setCamOn(false);
        void broadcastMediaState({ camOn: false });
      } finally {
        setCamBusy(false);
      }
      return;
    }

    if (next) {
      if (!navigator.mediaDevices?.getUserMedia) {
        setLocalMediaNote('Camera access is not supported in this browser context. Open Meetup over HTTPS.');
        notify('Camera API unavailable in this browser.', 'error');
        return;
      }
      setCamBusy(true);
      try {
        let videoStream: MediaStream;
        try {
          videoStream = await navigator.mediaDevices.getUserMedia({
            video: selectedCamId
              ? { deviceId: { exact: selectedCamId }, width: { ideal: 1280 }, height: { ideal: 720 } }
              : { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false,
          });
        } catch (constraintErr) {
          const errName =
            constraintErr && typeof constraintErr === 'object' && 'name' in constraintErr
              ? String((constraintErr as { name: unknown }).name)
              : '';
          if (errName === 'OverconstrainedError' || errName === 'ConstraintNotSatisfiedError') {
            videoStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          } else {
            throw constraintErr;
          }
        }

        const newVideoTrack = videoStream.getVideoTracks()[0];
        if (!newVideoTrack) throw new Error('No video track was returned by the camera.');

        if (!localStreamRef.current) localStreamRef.current = new MediaStream();
        localStreamRef.current.getVideoTracks().forEach((t) => {
          t.stop();
          localStreamRef.current!.removeTrack(t);
        });
        localStreamRef.current.addTrack(newVideoTrack);

        newVideoTrack.onended = () => {
          setCamOn(false);
          setLocalStreamVersion((v) => v + 1);
          void broadcastMediaState({ camOn: false });
        };

        setLocalMediaNote('');
        setActiveTab('video');
        setCamOn(true);
        setLocalStreamVersion((v) => v + 1);
        void broadcastMediaState({ camOn: true });
        void refreshDevices();
      } catch (err) {
        setLocalMediaNote(describeMediaError(err, 'camera'));
        notify('Unable to turn on camera — check browser permissions or device availability.', 'error');
        setCamOn(false);
        void broadcastMediaState({ camOn: false });
      } finally {
        setCamBusy(false);
      }
      return;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getVideoTracks().forEach((t) => {
        t.stop();
        localStreamRef.current!.removeTrack(t);
      });
    }
    setCamOn(false);
    setLocalStreamVersion((v) => v + 1);
    void broadcastMediaState({ camOn: false });
  }

  async function toggleScreenShare() {
    const lkRoom = livekitRoomRef.current;
    if (lkRoom && livekitState === 'connected') {
      const next = !screenSharing;
      try {
        await lkRoom.localParticipant.setScreenShareEnabled(next);
        const pub = lkRoom.localParticipant.getTrackPublication(Track.Source.ScreenShare);
        const track = next ? pub?.track?.mediaStreamTrack : null;
        screenStreamRef.current = track ? new MediaStream([track]) : null;
        setScreenSharing(next);
        void broadcastMediaState({ screenSharing: next });
        if (next) notify('Screen sharing started.', 'success');
      } catch {
        notify('Screen sharing cancelled or unsupported in this browser.', 'info');
      }
      return;
    }

    if (screenSharing) {
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      setScreenSharing(false);
      void broadcastMediaState({ screenSharing: false });
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      notify('Screen sharing is not supported in this browser.', 'info');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      screenStreamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          setScreenSharing(false);
          screenStreamRef.current = null;
          void broadcastMediaState({ screenSharing: false });
        };
      }
      setScreenSharing(true);
      void broadcastMediaState({ screenSharing: true });
      notify('Screen sharing started.', 'success');
    } catch {
      notify('Screen sharing cancelled or unsupported in this browser.', 'info');
    }
  }

  async function handleDeviceChange(kind: 'audioinput' | 'videoinput' | 'audiooutput', deviceId: string) {
    if (kind === 'audioinput') setSelectedMicId(deviceId);
    if (kind === 'videoinput') setSelectedCamId(deviceId);
    if (kind === 'audiooutput') setSelectedSpeakerId(deviceId);

    const lkRoom = livekitRoomRef.current;
    if (lkRoom && livekitState === 'connected') {
      try {
        await lkRoom.switchActiveDevice(kind, deviceId);
        notify(`Switched ${kind === 'videoinput' ? 'camera' : kind === 'audioinput' ? 'microphone' : 'speaker'}.`, 'success');
      } catch {
        notify('Unable to switch selected device.', 'error');
      }
      return;
    }

    // Local preview switch when LiveKit isn't configured
    if (kind === 'videoinput' && camOn && localStreamRef.current) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: deviceId } },
          audio: false,
        });
        const newTrack = stream.getVideoTracks()[0];
        if (newTrack) {
          localStreamRef.current.getVideoTracks().forEach((t) => {
            t.stop();
            localStreamRef.current!.removeTrack(t);
          });
          localStreamRef.current.addTrack(newTrack);
          setLocalStreamVersion((v) => v + 1);
        }
      } catch (err) {
        setLocalMediaNote(describeMediaError(err, 'camera'));
      }
    }
    if (kind === 'audioinput' && micOn && localStreamRef.current) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { deviceId: { exact: deviceId } },
          video: false,
        });
        const newTrack = stream.getAudioTracks()[0];
        if (newTrack) {
          localStreamRef.current.getAudioTracks().forEach((t) => {
            t.stop();
            localStreamRef.current!.removeTrack(t);
          });
          localStreamRef.current.addTrack(newTrack);
        }
      } catch (err) {
        setLocalMediaNote(describeMediaError(err, 'microphone'));
      }
    }
  }

  async function toggleParticipantCohost(participant: MeetingParticipant) {
    if (!meeting) return;
    const nextRole: 'cohost' | 'participant' = participant.role === 'cohost' ? 'participant' : 'cohost';
    setRoleBusyId(participant.id);
    try {
      const res = await apiFetch<{ participant: MeetingParticipant }>(
        `/api/meetings/${meeting.id}/participants/${participant.id}/role`,
        {
          method: 'PATCH',
          body: JSON.stringify({ role: nextRole }),
        },
      );
      setParticipants((prev) =>
        prev.map((p) => (p.id === res.participant.id ? { ...p, role: res.participant.role } : p)),
      );
      notify(
        nextRole === 'cohost'
          ? `${participant.displayName} is now a co-host.`
          : `${participant.displayName} is now a participant.`,
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to change role.', 'error');
    } finally {
      setRoleBusyId(null);
    }
  }

  async function toggleTranscription() {
    if (!meeting) return;
    const next = !meeting.transcriptionEnabled;
    try {
      const res = await apiFetch<{ meeting: MeetingRecord }>(`/api/meetings/${meeting.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ transcriptionEnabled: next }),
      });
      setMeeting(res.meeting);
      notify(
        next ? 'AI transcription enabled. Participants prompted for consent.' : 'AI transcription paused.',
        'info',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Moderator permission required.', 'error');
    }
  }

  function stopLiveCapture() {
    captureActiveRef.current = false;
    if (captureTimerRef.current) {
      window.clearTimeout(captureTimerRef.current);
      captureTimerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore stop errors
      }
    }
    recorderRef.current = null;
    captureStreamRef.current?.getTracks().forEach((t) => t.stop());
    captureStreamRef.current = null;
    setLiveCaptureOn(false);
  }

  async function toggleLiveCapture() {
    if (!meeting) return;
    if (liveCaptureOn) {
      stopLiveCapture();
      notify('Live audio chunk capture stopped.', 'info');
      return;
    }
    if (!meeting.transcriptionEnabled) {
      notify('Enable AI transcription before starting live audio capture.', 'info');
      return;
    }
    if (consentStatus && !consentStatus.allowed) {
      notify(consentStatus.reason || 'Participant consent is required first.', 'error');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      notify('Live audio chunk recording is not supported in this browser.', 'error');
      return;
    }

    setLiveCaptureBusy(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedMicId ? { deviceId: { exact: selectedMicId } } : true,
        video: false,
      });
      captureStreamRef.current = stream;
      captureChunkIndexRef.current = 0;
      captureStartMsRef.current = Date.now();
      captureActiveRef.current = true;
      setLiveCaptureOn(true);

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : '';

      const recordNextChunk = () => {
        if (!captureActiveRef.current || !captureStreamRef.current) return;
        const idx = captureChunkIndexRef.current;
        captureChunkIndexRef.current += 1;
        const offsetMs = Math.max(0, Date.now() - captureStartMsRef.current);
        let recorder: MediaRecorder;
        try {
          recorder = mimeType
            ? new MediaRecorder(captureStreamRef.current, { mimeType })
            : new MediaRecorder(captureStreamRef.current);
        } catch {
          stopLiveCapture();
          notify('Unable to start audio chunk recorder.', 'error');
          return;
        }
        recorderRef.current = recorder;
        const parts: BlobPart[] = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) parts.push(ev.data);
        };
        recorder.onstop = async () => {
          const blob = new Blob(parts, { type: (mimeType || 'audio/webm').split(';')[0] });
          if (blob.size > 1000 && meeting) {
            const fd = new FormData();
            fd.append('audio', blob, `chunk-${idx}.webm`);
            fd.append('offsetMs', String(offsetMs));
            fd.append('chunkIndex', String(idx));
            fd.append('isPartial', 'false');
            fd.append('idempotencyKey', `${meeting.id}:chunk:${idx}`);
            try {
              await apiFetch(`/api/meetings/${meeting.id}/transcribe-chunk`, {
                method: 'POST',
                body: fd,
              });
            } catch (err) {
              if (err instanceof ApiError && (err.status === 403 || err.status === 503)) {
                stopLiveCapture();
                notify(err.message, 'error');
              }
            }
          }
          if (captureActiveRef.current) {
            recordNextChunk();
          }
        };
        recorder.start();
        captureTimerRef.current = window.setTimeout(() => {
          if (recorder.state === 'recording') {
            try {
              recorder.stop();
            } catch {
              // ignore
            }
          }
        }, 12000);
      };

      recordNextChunk();
      notify('Live chunked transcription started (12s intervals).', 'success');
    } catch (err) {
      stopLiveCapture();
      notify(describeMediaError(err, 'microphone'), 'error');
    } finally {
      setLiveCaptureBusy(false);
    }
  }

  async function submitConsent(consented: boolean) {
    if (!meeting) return;
    try {
      const res = await apiFetch<{
        consent: ConsentRecord;
        consentStatus?: ConsentGateStatus;
        cancelledJobs?: number;
      }>(`/api/meetings/${meeting.id}/consent`, {
        method: 'POST',
        body: JSON.stringify({ consented }),
      });
      setConsents((prev) => {
        const rest = prev.filter((item) => item.participantName !== res.consent.participantName);
        return [...rest, res.consent];
      });
      if (res.consentStatus) setConsentStatus(res.consentStatus);
      if (!consented && liveCaptureOn) {
        stopLiveCapture();
      }
      if (consented) {
        notify('Transcription consent recorded.', 'info');
      } else if (res.cancelledJobs && res.cancelledJobs > 0) {
        notify(`Consent withdrawn. ${res.cancelledJobs} pending transcription job(s) cancelled.`, 'info');
      } else {
        notify('Consent withdrawn — you opted out of transcription.', 'info');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save consent.', 'error');
    }
  }

  function handleChatInputChange(value: string) {
    setChatInput(value);
    if (!meeting || !socketRef.current?.connected) return;
    socketRef.current.emit('room:chat-typing', { code: meeting.code, typing: value.trim().length > 0 });
    if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
    typingTimerRef.current = window.setTimeout(() => {
      socketRef.current?.emit('room:chat-typing', { code: meeting.code, typing: false });
    }, 2000);
  }

  async function sendChat(e: FormEvent) {
    e.preventDefault();
    if (!meeting || !chatInput.trim()) return;
    const body = chatInput.trim();
    setChatInput('');
    socketRef.current?.emit('room:chat-typing', { code: meeting.code, typing: false });
    try {
      const res = await apiFetch<{ message: ChatMessage }>(`/api/meetings/${meeting.id}/chat`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      });
      setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to send chat message.', 'error');
    }
  }

  async function addQuickTranscript(e: FormEvent) {
    e.preventDefault();
    if (!meeting || !quickTranscript.trim()) return;
    try {
      await apiFetch(`/api/meetings/${meeting.id}/transcript/segments`, {
        method: 'POST',
        body: JSON.stringify({
          speakerLabel: user.name,
          timestampMs: elapsedSec * 1000,
          text: quickTranscript.trim(),
        }),
      });
      setQuickTranscript('');
      notify('Logged statement to meeting transcript.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to log transcript line.', 'error');
    }
  }

  async function ensureRoomBoard() {
    if (roomBoards[0]) {
      setActiveTab('whiteboard');
      return;
    }
    if (!meeting) return;
    try {
      const res = await apiFetch<{ whiteboard: WhiteboardRecord }>('/api/whiteboards', {
        method: 'POST',
        body: JSON.stringify({ title: `${meeting.title} Board`, meetingId: meeting.id }),
      });
      setRoomBoards([res.whiteboard]);
      setActiveTab('whiteboard');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to open whiteboard.', 'error');
    }
  }

  // Leave only disconnects the current participant (never terminates an active meeting)
  function handleLeaveOnly() {
    if (meeting && socketRef.current?.connected) {
      socketRef.current.emit('room:leave', { code: meeting.code });
    }
    livekitRoomRef.current?.removeAllListeners();
    livekitRoomRef.current?.disconnect();
    livekitRoomRef.current = null;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    onExit();
  }

  // Explicit host/co-host action to terminate the meeting for all participants
  async function handleEndForAll() {
    if (!meeting) return;
    try {
      await apiFetch(`/api/meetings/${meeting.id}/end`, { method: 'POST' });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to end meeting.', 'error');
      return;
    }
    handleLeaveOnly();
  }

  const stageTiles = useMemo(() => {
    const items: Array<{
      id: string;
      isScreenSharing: boolean;
      isSpeaking: boolean;
      role: RoomRole;
      kind: 'local' | 'remote';
      tile?: LiveKitTile;
    }> = [
      {
        id: 'local',
        isScreenSharing: screenSharing,
        isSpeaking: localSpeaking || micOn,
        role: myRole,
        kind: 'local',
      },
      ...lkTiles.map((tile) => ({
        id: tile.identity,
        isScreenSharing: Boolean(tile.screenTrack),
        isSpeaking: tile.isSpeaking,
        role: tile.role,
        kind: 'remote' as const,
        tile,
      })),
    ];
    return items;
  }, [lkTiles, localSpeaking, micOn, myRole, screenSharing]);

  const primarySpeakerId = useMemo(
    () => selectPrimarySpeakerId(stageTiles) ?? 'local',
    [stageTiles],
  );

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--bg)] flex items-center justify-center text-sm text-[var(--fg-secondary)]">
        Joining Meetup room {code}...
      </div>
    );
  }

  if (error || !meeting) {
    return (
      <div className="min-h-screen bg-[var(--bg)] flex flex-col items-center justify-center p-6 text-center">
        <h1 className="text-xl font-bold text-[var(--fg)]">Unable to join meeting</h1>
        <p className="text-sm text-[var(--fg-secondary)] mt-2">{error || 'Meeting room not found.'}</p>
        <button
          type="button"
          onClick={onExit}
          className="mt-5 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-sm font-semibold px-4 py-2.5 cursor-pointer"
        >
          Back to Meetup
        </button>
      </div>
    );
  }

  const myConsent = consents.find((c) => c.userId === user.id || c.participantName === user.name);
  const remoteScreenTile = lkTiles.find((t) => t.screenTrack !== null) ?? null;
  const isHost = meeting.hostId === user.id || user.role === 'admin' || myRole === 'host';
  const canModerate = isHost || canModerateRole(myRole);
  const actingHostPeer = hostStatus?.actingHostUserId
    ? livePeers.find((p) => p.userId === hostStatus.actingHostUserId)
    : null;
  const typingNames = Array.from(typingUsers.values());

  return (
    <div className="h-[100dvh] overflow-hidden bg-[var(--bg)] text-[var(--fg)] flex flex-col">
      {/* Room Header */}
      <header className="min-h-16 py-2 px-3 sm:px-6 border-b border-[var(--border)] bg-[var(--surface-solid)] flex items-center justify-between gap-2 sm:gap-4 shrink-0">
        <div className="min-w-0 flex-1">
          <h1 className="text-sm sm:text-base font-bold text-[var(--fg)] truncate">{meeting.title}</h1>
          <div className="flex items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs text-[var(--fg-secondary)] tabular-nums whitespace-nowrap overflow-hidden">
            <span className="font-mono text-[var(--fg)] whitespace-nowrap shrink-0">{meeting.code}</span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap shrink-0">{formatDuration(elapsedSec)}</span>
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            <span className="hidden sm:inline-flex items-center gap-1.5 whitespace-nowrap shrink-0">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connectionState === 'connected'
                    ? 'bg-emerald-500'
                    : connectionState === 'reconnecting'
                      ? 'bg-amber-500 animate-pulse'
                      : 'bg-rose-500'
                }`}
              />
              {connectionState === 'connected'
                ? 'Connected'
                : connectionState === 'reconnecting'
                  ? 'Reconnecting...'
                  : 'Connecting'}
            </span>
            {livekitState === 'connected' && <ConnectionQualityBars quality={localQuality} onLime />}
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <ThemeToggle variant="icon" />

          <button
            type="button"
            onClick={() => setLayoutMode(layoutMode === 'gallery' ? 'speaker' : 'gallery')}
            aria-label={layoutMode === 'gallery' ? 'Switch to speaker view' : 'Switch to gallery view'}
            className="hidden md:inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs text-[var(--fg)] hover:border-[var(--border-strong)] cursor-pointer whitespace-nowrap"
          >
            {layoutMode === 'gallery' ? <Square className="h-3.5 w-3.5" /> : <LayoutGrid className="h-3.5 w-3.5" />}
            {layoutMode === 'gallery' ? 'Speaker' : 'Gallery'}
          </button>

          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(meeting.code).catch(() => {});
              notify(`Copied code ${meeting.code}`, 'info');
            }}
            className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs text-[var(--fg)] hover:border-[var(--border-strong)] cursor-pointer whitespace-nowrap"
          >
            <Copy className="h-3.5 w-3.5" />
            Copy code
          </button>

          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
            <button
              type="button"
              onClick={() => setActiveTab('video')}
              className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                activeTab === 'video' ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]' : 'text-[var(--fg-secondary)]'
              }`}
            >
              Stage
            </button>
            <button
              type="button"
              onClick={ensureRoomBoard}
              className={`px-3 py-1 text-xs font-medium rounded-md inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                activeTab === 'whiteboard' ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]' : 'text-[var(--fg-secondary)]'
              }`}
            >
              <PenTool className="h-3 w-3" />
              Board
            </button>
          </div>
        </div>
      </header>

      {/* Host Disconnection Grace Period / Acting Co-host Banner */}
      {hostStatus?.status === 'reconnecting' && (
        <div
          role="status"
          className="px-4 sm:px-6 py-2 bg-[var(--surface-muted)] border-b border-[var(--border-strong)] text-xs text-[var(--fg)] flex items-center justify-between gap-3"
        >
          <span>
            {hostStatus.hostName} disconnected — waiting to reconnect
            {graceRemainingSec !== null ? ` (${formatDuration(graceRemainingSec)} grace period remaining). ` : '. '}
            Meeting remains active.
          </span>
        </div>
      )}

      {hostStatus?.status === 'cohost_acting' && (
        <div
          role="status"
          className="px-4 sm:px-6 py-2 bg-[var(--surface-muted)] border-b border-[var(--border-strong)] text-xs text-[var(--fg)]"
        >
          {actingHostPeer?.name || 'A co-host'} is acting host while {hostStatus.hostName} reconnects.
        </div>
      )}

      {/* Meeting Ended Overlay Banner */}
      {meetingEndedReason && (
        <div className="px-4 sm:px-6 py-3 bg-[var(--danger-bg)] border-b border-[var(--danger-border)] flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--danger-fg)]">
          <span>{meetingEndedReason}</span>
          <button
            type="button"
            onClick={onExit}
            className="rounded-md bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] font-semibold px-3 py-1.5 cursor-pointer"
          >
            Return to dashboard
          </button>
        </div>
      )}

      {/* AI Transcription Consent Banner */}
      {meeting.transcriptionEnabled && !myConsent && !meetingEndedReason && (
        <div className="px-4 sm:px-6 py-2.5 bg-[var(--surface-muted)] border-b border-[var(--border-strong)] flex flex-wrap items-center justify-between gap-3 text-xs">
          <p className="text-[var(--fg)] inline-flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--fg)] shrink-0" />
            <span>
              AI transcription is enabled for this meeting. Please confirm your consent before audio is processed.
            </span>
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => submitConsent(false)}
              className="rounded-md border border-[var(--border)] px-3 py-1.5 text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
            >
              Decline
            </button>
            <button
              type="button"
              onClick={() => submitConsent(true)}
              className="rounded-md bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] font-semibold px-3 py-1.5 cursor-pointer"
            >
              I consent
            </button>
          </div>
        </div>
      )}

      {/* Room Workspace Body */}
      <div className="relative flex-1 flex flex-col lg:flex-row min-h-0 overflow-y-auto lg:overflow-hidden">
        <main className="flex-1 p-3 sm:p-5 lg:overflow-y-auto flex flex-col gap-3 sm:gap-4 min-h-0">
          {livekitNote && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-xs text-[var(--fg-secondary)] flex flex-wrap items-center justify-between gap-2">
              <span>{livekitNote}</span>
              {livekitState === 'error' && !meetingEndedReason && (
                <button
                  type="button"
                  onClick={() => setLivekitAttempt((n) => n + 1)}
                  className="inline-flex items-center gap-1 text-[var(--fg)] font-medium hover:underline cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  Reconnect
                </button>
              )}
            </div>
          )}

          {localMediaNote && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-xs text-[var(--fg-secondary)]">
              {localMediaNote}
            </div>
          )}

          {showDevices && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label htmlFor="device-mic" className="block text-[var(--fg-secondary)] mb-1">
                  Microphone
                </label>
                <select
                  id="device-mic"
                  value={selectedMicId}
                  onChange={(e) => handleDeviceChange('audioinput', e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2 text-[var(--fg)]"
                >
                  {audioInputs.length === 0 ? (
                    <option value="">Default microphone</option>
                  ) : (
                    audioInputs.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Microphone ${idx + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div>
                <label htmlFor="device-cam" className="block text-[var(--fg-secondary)] mb-1">
                  Camera
                </label>
                <select
                  id="device-cam"
                  value={selectedCamId}
                  onChange={(e) => handleDeviceChange('videoinput', e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2 text-[var(--fg)]"
                >
                  {videoInputs.length === 0 ? (
                    <option value="">Default camera</option>
                  ) : (
                    videoInputs.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Camera ${idx + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div>
                <label htmlFor="device-spk" className="block text-[var(--fg-secondary)] mb-1">
                  Speaker output
                </label>
                <select
                  id="device-spk"
                  value={selectedSpeakerId}
                  onChange={(e) => handleDeviceChange('audiooutput', e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2 text-[var(--fg)]"
                >
                  {audioOutputs.length === 0 ? (
                    <option value="">System default</option>
                  ) : (
                    audioOutputs.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Speaker ${idx + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>
          )}

          {activeTab === 'whiteboard' && roomBoards[0] ? (
            <WhiteboardCanvas
              boardId={roomBoards[0].id}
              userName={user.name}
              notify={notify}
              compact
            />
          ) : (
            <div className="flex-1 flex flex-col gap-4">
              {remoteScreenTile && remoteScreenTile.screenTrack && (
                <RemoteScreenShareBanner
                  name={remoteScreenTile.name}
                  track={remoteScreenTile.screenTrack}
                />
              )}

              {screenSharing && (
                <div className="relative rounded-xl border-2 border-[#CFFF74] bg-[#2F3A1D] overflow-hidden aspect-video max-h-[52vh]">
                  <video
                    ref={screenVideoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full h-full object-contain"
                  />
                  <div className="absolute bottom-3 left-3 flex items-center gap-2 rounded-lg bg-[#2F3A1D]/90 border border-[#CFFF74]/40 px-3 py-1.5 text-xs text-[#CFFF74]">
                    <span>Sharing your screen</span>
                    <button
                      type="button"
                      onClick={toggleScreenShare}
                      className="text-[#CFFF74] font-semibold hover:underline cursor-pointer"
                    >
                      Stop
                    </button>
                  </div>
                </div>
              )}

              {layoutMode === 'speaker' && lkTiles.length > 0 ? (
                <div className="flex flex-col gap-3 flex-1">
                  {primarySpeakerId === 'local' ? (
                    <LocalTile
                      videoRef={localVideoRef}
                      user={user}
                      myRole={myRole}
                      micOn={micOn}
                      camOn={camOn}
                      speaking={localSpeaking || micOn}
                      quality={localQuality}
                      showQuality={livekitState === 'connected'}
                      large
                    />
                  ) : (
                    <LiveKitRemoteTile
                      tile={lkTiles.find((t) => t.identity === primarySpeakerId) ?? lkTiles[0]}
                      large
                    />
                  )}
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                    {primarySpeakerId !== 'local' && (
                      <LocalTile
                        videoRef={localVideoRef}
                        user={user}
                        myRole={myRole}
                        micOn={micOn}
                        camOn={camOn}
                        speaking={localSpeaking || micOn}
                        quality={localQuality}
                        showQuality={livekitState === 'connected'}
                      />
                    )}
                    {lkTiles
                      .filter((t) => t.identity !== primarySpeakerId)
                      .map((tile) => (
                        <LiveKitRemoteTile key={tile.identity} tile={tile} />
                      ))}
                  </div>
                </div>
              ) : (
                <div
                  className={`grid gap-4 flex-1 ${
                    lkTiles.length === 0
                      ? 'grid-cols-1 max-w-4xl w-full mx-auto'
                      : lkTiles.length === 1
                        ? 'grid-cols-1 md:grid-cols-2'
                        : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3'
                  }`}
                >
                  <LocalTile
                    videoRef={localVideoRef}
                    user={user}
                    myRole={myRole}
                    micOn={micOn}
                    camOn={camOn}
                    speaking={localSpeaking || micOn}
                    quality={localQuality}
                    showQuality={livekitState === 'connected'}
                    large={lkTiles.length === 0}
                  />
                  {lkTiles.map((tile) => (
                    <LiveKitRemoteTile key={tile.identity} tile={tile} />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Bottom transport status line */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--fg-muted)] pt-1">
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3 w-3 text-[var(--fg)]" />
              LiveKit SFU transport (
              {livekitState === 'connected'
                ? 'connected · DTLS-SRTP'
                : livekitState === 'reconnecting'
                  ? 'reconnecting'
                  : livekitState === 'unconfigured'
                    ? 'unconfigured · local preview mode'
                    : livekitState === 'connecting'
                      ? 'connecting'
                      : 'offline'}
              ) · Socket.IO for room events.
            </span>
            <button
              type="button"
              onClick={() => onOpenAiNotes(meeting.id)}
              className="text-[var(--fg)] hover:underline cursor-pointer"
            >
              Open AI notes workspace
            </button>
          </div>
        </main>

        {/* Collapsible Side Drawer (Overlay on <lg so video never squishes; docked on lg+) */}
        {sidePanel && (
          <>
            <button
              type="button"
              aria-label="Dismiss side panel"
              onClick={() => setSidePanel(null)}
              className="lg:hidden fixed inset-0 bottom-[68px] z-30 bg-[var(--scrim)] cursor-pointer"
            />
            <aside className="fixed inset-x-0 bottom-[68px] z-40 max-h-[62dvh] rounded-t-xl border-t border-[var(--border)] bg-[var(--surface-solid)] flex flex-col shadow-2xl lg:static lg:z-auto lg:w-[340px] lg:max-h-none lg:rounded-none lg:border-t-0 lg:border-l lg:shadow-none shrink-0">
            <div className="flex items-center justify-between px-4 h-12 border-b border-[var(--border)]">
              <div className="flex items-center gap-1">
                {(['chat', 'people', 'ai'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setSidePanel(tab)}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium capitalize cursor-pointer ${
                      sidePanel === tab
                        ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]'
                        : 'text-[var(--fg-secondary)] hover:text-[var(--fg)]'
                    }`}
                  >
                    {tab === 'ai' ? 'AI Assist' : tab}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setSidePanel(null)}
                aria-label="Close panel"
                className="p-1 text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {sidePanel === 'chat' && (
              <>
                <div className="flex-1 overflow-y-auto p-4 space-y-3">
                  {messages.length === 0 ? (
                    <p className="text-xs text-[var(--fg-muted)] text-center py-6">
                      No messages yet. Say hello to everyone in the room.
                    </p>
                  ) : (
                    messages.map((m) => (
                      <div key={m.id} className="space-y-0.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-xs font-semibold text-[var(--fg)]">{m.senderName}</span>
                          <span className="text-[10px] text-[var(--fg-muted)] tabular-nums">
                            {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                        <p className="text-sm text-[var(--fg)] leading-relaxed break-words">{m.body}</p>
                      </div>
                    ))
                  )}
                  {typingNames.length > 0 && (
                    <p className="text-[11px] text-[var(--fg-secondary)] italic">
                      {typingNames.join(', ')} {typingNames.length === 1 ? 'is' : 'are'} typing...
                    </p>
                  )}
                </div>
                <form onSubmit={sendChat} className="p-3 border-t border-[var(--border)] flex items-center gap-2">
                  <label htmlFor="room-chat-input" className="sr-only">
                    Send message
                  </label>
                  <input
                    id="room-chat-input"
                    type="text"
                    value={chatInput}
                    onChange={(e) => handleChatInputChange(e.target.value)}
                    placeholder="Message everyone..."
                    className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                  />
                  <button
                    type="submit"
                    aria-label="Send chat message"
                    className="p-2.5 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] hover:bg-[var(--primary-btn-hover)] cursor-pointer"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                </form>
              </>
            )}

            {sidePanel === 'people' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                <p className="text-xs text-[var(--fg-muted)]">
                  Active in room ({Math.max(1, livePeers.length)})
                </p>
                {(livePeers.length > 0
                  ? livePeers
                  : [
                      {
                        socketId: 'self',
                        userId: user.id,
                        name: user.name,
                        avatarUrl: user.avatarUrl,
                        role: myRole,
                        actingHost: false,
                        micOn,
                        camOn,
                        screenSharing,
                        handRaised,
                      },
                    ]
                ).map((p) => {
                  const dbParticipant = participants.find((item) => item.userId === p.userId);
                  const roleLabel =
                    p.role === 'host'
                      ? 'Host'
                      : p.actingHost
                        ? 'Acting Host'
                        : p.role === 'cohost'
                          ? 'Co-host'
                          : 'Participant';
                  return (
                    <div key={p.socketId} className="flex items-center justify-between gap-2 py-1.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <UserAvatar name={p.name} src={p.avatarUrl} size="sm" />
                        <div className="min-w-0">
                          <p className="text-sm text-[var(--fg)] truncate">
                            {p.name} {p.userId === user.id ? '(You)' : ''}
                          </p>
                          <p className="text-[11px] text-[var(--fg-muted)]">
                            {roleLabel} · {p.micOn ? 'Mic on' : 'Muted'}
                            {p.handRaised ? ' · Hand raised' : ''}
                          </p>
                        </div>
                      </div>
                      {isHost && p.userId !== meeting.hostId && dbParticipant && (
                        <button
                          type="button"
                          disabled={roleBusyId === dbParticipant.id}
                          onClick={() => toggleParticipantCohost(dbParticipant)}
                          className="shrink-0 inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)] px-2 py-1 text-[10px] font-medium text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer disabled:opacity-50"
                        >
                          <UserCheck className="h-3 w-3" />
                          {dbParticipant.role === 'cohost' ? 'Remove' : 'Co-host'}
                        </button>
                      )}
                    </div>
                  );
                })}

                {participants.length > 0 && (
                  <div className="pt-4 border-t border-[var(--border)]">
                    <p className="text-xs text-[var(--fg-muted)] mb-2">Invited roster</p>
                    <div className="space-y-2">
                      {participants.map((p) => (
                        <div key={p.id} className="text-xs text-[var(--fg-secondary)] flex items-center justify-between gap-2">
                          <span className="truncate">{p.displayName}</span>
                          <span className="text-[var(--fg-muted)] capitalize shrink-0">{p.role}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {sidePanel === 'ai' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-[var(--fg)]">Transcription status</p>
                    <span
                      className={`text-[10px] font-medium ${
                        meeting.transcriptionEnabled ? 'text-[var(--fg)]' : 'text-[var(--fg-muted)]'
                      }`}
                    >
                      {meeting.transcriptionEnabled ? 'Enabled' : 'Paused'}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--fg-secondary)]">
                    {consentStatus?.reason
                      ? consentStatus.reason
                      : meeting.transcriptionEnabled
                        ? 'Consent policy satisfied for audio processing.'
                        : 'Paused. Enable to prompt participant consent.'}
                  </p>
                  {canModerate && (
                    <div className="flex flex-col gap-2">
                      <button
                        type="button"
                        onClick={toggleTranscription}
                        className="w-full rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold py-2 cursor-pointer"
                      >
                        {meeting.transcriptionEnabled ? 'Pause transcription' : 'Enable AI transcription'}
                      </button>
                      {meeting.transcriptionEnabled && (
                        <button
                          type="button"
                          disabled={liveCaptureBusy}
                          onClick={toggleLiveCapture}
                          className={`w-full rounded-lg border text-xs font-semibold py-2 cursor-pointer disabled:opacity-60 ${
                            liveCaptureOn
                              ? 'border-[var(--border-strong)] bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]'
                              : 'border-[var(--border-strong)] bg-[var(--surface)] text-[var(--fg)] hover:bg-[var(--surface-muted)]'
                          }`}
                        >
                          {liveCaptureOn ? 'Stop live audio capture' : 'Start live audio capture (12s)'}
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-xs font-medium text-[var(--fg-secondary)]">
                      Participant consent ({consents.filter((c) => c.consented).length})
                    </p>
                    {meeting.transcriptionEnabled && (
                      <button
                        type="button"
                        onClick={() => submitConsent(!(myConsent?.consented === true))}
                        className={`text-[11px] font-medium hover:underline cursor-pointer ${
                          myConsent?.consented ? 'text-[var(--fg)] font-semibold' : 'text-[var(--fg)]'
                        }`}
                      >
                        {myConsent?.consented ? 'Withdraw my consent' : 'Give consent'}
                      </button>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {consents.length === 0 ? (
                      <p className="text-xs text-[var(--fg-muted)]">No responses recorded yet.</p>
                    ) : (
                      consents.map((c) => (
                        <div key={c.id} className="flex items-center justify-between text-xs">
                          <span className="text-[var(--fg)]">{c.participantName}</span>
                          <span className={c.consented ? 'text-[var(--fg)]' : 'text-[var(--fg)] font-semibold'}>
                            {c.consented ? 'Consented' : 'Withdrawn'}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {liveSnippets.length > 0 && (
                  <div className="pt-3 border-t border-[var(--border)] space-y-2">
                    <p className="text-xs font-medium text-[var(--fg-secondary)]">Live transcript preview</p>
                    <div className="space-y-2 max-h-36 overflow-y-auto pr-1">
                      {liveSnippets.map((snip) => (
                        <div key={snip.id} className="text-xs leading-relaxed">
                          <span className="font-semibold text-[var(--fg)]">{snip.speakerLabel}: </span>
                          <span className={snip.isPartial ? 'text-[var(--fg-secondary)] italic' : 'text-[var(--fg)]'}>
                            {snip.text}
                          </span>
                          {snip.overlapWarning && (
                            <span className="ml-1 text-[10px] text-[var(--fg)]">[overlap]</span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <form onSubmit={addQuickTranscript} className="space-y-2 pt-3 border-t border-[var(--border)]">
                  <label htmlFor="quick-transcript" className="block text-xs font-medium text-[var(--fg-secondary)]">
                    Log note to live transcript
                  </label>
                  <textarea
                    id="quick-transcript"
                    rows={3}
                    value={quickTranscript}
                    onChange={(e) => setQuickTranscript(e.target.value)}
                    placeholder="Capture a key quote or decision..."
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!quickTranscript.trim()}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] hover:border-[var(--border-strong)] text-xs font-medium text-[var(--fg)] py-2 cursor-pointer disabled:opacity-50"
                  >
                    Add to transcript
                  </button>
                </form>

                <button
                  type="button"
                  onClick={() => onOpenAiNotes(meeting.id)}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] text-[var(--fg)] text-xs font-semibold py-2.5 hover:bg-[var(--surface-muted)] cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Generate & review AI notes
                </button>
              </div>
            )}
          </aside>
          </>
        )}
      </div>

      {/* Bottom Meeting Controls Dock */}
      <footer className="h-[68px] sm:h-[72px] px-2 sm:px-4 lg:px-6 border-t border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-1 sm:gap-2 shrink-0 overflow-x-auto">
        <div className="flex items-center gap-1 sm:gap-1.5 lg:gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleMic}
            disabled={micBusy}
            aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'}
            className={`inline-flex items-center justify-center gap-2 rounded-lg p-2.5 lg:px-3.5 lg:py-2.5 text-xs font-semibold transition-colors cursor-pointer shrink-0 disabled:opacity-60 ${
              micOn
                ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]'
                : 'border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--fg)] hover:border-[var(--border-strong)]'
            }`}
          >
            {micOn ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
            <span className="hidden lg:inline">{micOn ? 'Mute' : 'Unmute'}</span>
          </button>

          <button
            type="button"
            onClick={toggleCam}
            disabled={camBusy}
            aria-label={camOn ? 'Turn off camera' : 'Turn on camera'}
            className={`inline-flex items-center justify-center gap-2 rounded-lg p-2.5 lg:px-3.5 lg:py-2.5 text-xs font-semibold transition-colors cursor-pointer shrink-0 disabled:opacity-60 ${
              camOn
                ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]'
                : 'border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--fg)] hover:border-[var(--border-strong)]'
            }`}
          >
            {camOn ? <Video className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}
            <span className="hidden lg:inline">{camBusy ? 'Starting...' : camOn ? 'Stop video' : 'Start video'}</span>
          </button>

          <button
            type="button"
            onClick={toggleScreenShare}
            aria-label={screenSharing ? 'Stop screen share' : 'Share screen'}
            className={`inline-flex items-center justify-center gap-2 rounded-lg p-2.5 lg:px-3.5 lg:py-2.5 text-xs font-medium transition-colors cursor-pointer shrink-0 ${
              screenSharing
                ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]'
                : 'border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--fg)] hover:border-[var(--border-strong)]'
            }`}
          >
            <MonitorUp className="h-4 w-4" />
            <span className="hidden xl:inline">{screenSharing ? 'Stop share' : 'Share screen'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowDevices((v) => !v)}
            aria-label="Device settings"
            className={`p-2.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
              showDevices
                ? 'bg-[var(--surface-muted)] text-[var(--fg)] border border-[var(--border-strong)]'
                : 'border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--fg-secondary)] hover:text-[var(--fg)]'
            }`}
          >
            <Settings2 className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !handRaised;
              setHandRaised(next);
              void broadcastMediaState({ handRaised: next });
            }}
            aria-label={handRaised ? 'Lower hand' : 'Raise hand'}
            className={`p-2.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
              handRaised
                ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]'
                : 'border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--fg-secondary)] hover:text-[var(--fg)]'
            }`}
          >
            <Hand className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 lg:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setSidePanel(sidePanel === 'chat' ? null : 'chat')}
            aria-label="Toggle chat"
            className={`p-2.5 rounded-lg cursor-pointer shrink-0 ${
              sidePanel === 'chat'
                ? 'bg-[var(--surface-muted)] text-[var(--fg)] border border-[var(--border-strong)]'
                : 'border border-[var(--border)] text-[var(--fg-secondary)] hover:text-[var(--fg)]'
            }`}
          >
            <MessageSquare className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setSidePanel(sidePanel === 'people' ? null : 'people')}
            aria-label="Toggle participants"
            className={`p-2.5 rounded-lg cursor-pointer shrink-0 ${
              sidePanel === 'people'
                ? 'bg-[var(--surface-muted)] text-[var(--fg)] border border-[var(--border-strong)]'
                : 'border border-[var(--border)] text-[var(--fg-secondary)] hover:text-[var(--fg)]'
            }`}
          >
            <Users className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setSidePanel(sidePanel === 'ai' ? null : 'ai')}
            aria-label="Toggle AI assistant"
            className={`p-2.5 rounded-lg cursor-pointer shrink-0 ${
              sidePanel === 'ai'
                ? 'bg-[var(--surface-muted)] text-[var(--fg)] border border-[var(--border-strong)]'
                : 'border border-[var(--border)] text-[var(--fg-secondary)] hover:text-[var(--fg)]'
            }`}
          >
            <Sparkles className="h-4 w-4" />
          </button>

          {canModerate && !meetingEndedReason && (
            <button
              type="button"
              onClick={handleEndForAll}
              aria-label="End meeting for all"
              className="hidden sm:inline-flex items-center justify-center rounded-lg border border-[var(--border-strong)] text-[var(--fg)] font-semibold hover:bg-[#2F3A1D] text-xs font-medium px-2.5 lg:px-3 py-2.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              End for all
            </button>
          )}

          <button
            type="button"
            onClick={handleLeaveOnly}
            aria-label="Leave meeting"
            className="sm:ml-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#2F3A1D] hover:bg-[#2F3A1D]/85 text-[#CFFF74] border border-[var(--border-strong)] text-xs font-semibold p-2.5 lg:px-4 lg:py-2.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <PhoneOff className="h-4 w-4" />
            <span className="hidden lg:inline">Leave</span>
          </button>
        </div>
      </footer>
    </div>
  );
}

function LocalTile({
  videoRef,
  user,
  myRole,
  micOn,
  camOn,
  speaking,
  quality,
  showQuality,
  large,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  user: UserProfile;
  myRole: RoomRole;
  micOn: boolean;
  camOn: boolean;
  speaking: boolean;
  quality: ConnectionQualityInfo;
  showQuality: boolean;
  large?: boolean;
}) {
  return (
    <div
      className={`relative rounded-xl overflow-hidden bg-[#2F3A1D] border aspect-video w-full flex items-center justify-center ${
        large ? 'min-h-[260px] max-h-[68vh]' : 'min-h-[140px]'
      } ${speaking ? 'border-[#CFFF74]' : 'border-[var(--border)]'}`}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={`w-full h-full object-cover scale-x-[-1] ${camOn ? 'block' : 'hidden'}`}
      />
      {!camOn && (
        <div className="flex flex-col items-center gap-2 py-6">
          <div className="rounded-full ring-2 ring-[#CFFF74]/40">
            <UserAvatar name={user.name} src={user.avatarUrl} size={large ? 'xl' : 'md'} />
          </div>
          <p className="text-sm font-medium text-[#CFFF74]">{user.name} (You)</p>
          {large && <p className="text-xs text-[#CFFF74]">{micOn ? 'Audio active' : 'Camera & mic off'}</p>}
        </div>
      )}
      <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between text-xs gap-2">
        <span className="rounded-md bg-[#2F3A1D]/88 px-2.5 py-1 text-[#CFFF74] truncate inline-flex items-center gap-2">
          {user.name} (You){myRole === 'host' ? ' · Host' : myRole === 'cohost' ? ' · Co-host' : ''}
          {showQuality && <ConnectionQualityBars quality={quality} />}
        </span>
        <span className="rounded-md bg-[#2F3A1D]/88 px-2 py-1 text-[#CFFF74] shrink-0">
          {micOn ? 'Mic on' : 'Muted'}
        </span>
      </div>
    </div>
  );
}

function RemoteScreenShareBanner({ name, track }: { name: string; track: RemoteTrack }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);

  return (
    <div className="relative rounded-xl border-2 border-[#CFFF74] bg-[#2F3A1D] overflow-hidden aspect-video max-h-[52vh]">
      <video ref={ref} autoPlay playsInline className="w-full h-full object-contain" />
      <div className="absolute bottom-3 left-3 rounded-lg bg-[#2F3A1D]/90 border border-[#CFFF74]/40 px-3 py-1.5 text-xs text-[#CFFF74]">
        {name} is sharing their screen
      </div>
    </div>
  );
}

function LiveKitRemoteTile({ tile, large }: { tile: LiveKitTile; large?: boolean }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    const track = tile.videoTrack;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [tile.videoTrack]);

  useEffect(() => {
    const el = audioRef.current;
    const track = tile.audioTrack;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [tile.audioTrack]);

  return (
    <div
      className={`relative rounded-xl overflow-hidden bg-[#2F3A1D] border aspect-video w-full flex items-center justify-center ${
        large ? 'min-h-[260px] max-h-[68vh]' : 'min-h-[140px]'
      } ${tile.isSpeaking ? 'border-[#CFFF74]' : 'border-[#2F3A1D]/30'}`}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        className={`w-full h-full object-cover ${tile.camOn ? 'block' : 'hidden'}`}
      />
      <audio ref={audioRef} autoPlay />
      {!tile.camOn && (
        <div className="flex flex-col items-center gap-2 py-6">
          <div className="rounded-full ring-2 ring-[#CFFF74]/40">
            <UserAvatar name={tile.name} src={null} size={large ? 'xl' : 'md'} />
          </div>
          <p className="text-sm font-medium text-[#CFFF74]">{tile.name}</p>
        </div>
      )}
      <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between text-xs gap-2">
        <span className="rounded-md bg-[#2F3A1D]/88 px-2.5 py-1 text-[#CFFF74] truncate inline-flex items-center gap-2">
          {tile.name}
          {tile.role === 'host' ? ' · Host' : tile.role === 'cohost' ? ' · Co-host' : ''}
          <ConnectionQualityBars quality={tile.quality} />
        </span>
        <span className="rounded-md bg-[#2F3A1D]/88 px-2 py-1 text-[#CFFF74] shrink-0">
          {tile.isSpeaking ? 'Speaking' : tile.micOn ? 'Mic on' : 'Muted'}
        </span>
      </div>
    </div>
  );
}
