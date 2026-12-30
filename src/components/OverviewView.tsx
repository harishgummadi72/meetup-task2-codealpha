import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRight,
  CalendarPlus,
  Copy,
  FileText,
  FolderOpen,
  LogIn,
  Sparkles,
  Video,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  AiNoteRecord,
  AppSection,
  MeetingRecord,
  NotificationRecord,
  SharedFileRecord,
  UserProfile,
} from '../types/meetup';
import { formatFileSize } from '../utils/meetupLogic';

interface OverviewData {
  stats: {
    upcomingCount: number;
    notesCount: number;
    openActionItems: number;
    filesCount: number;
    whiteboardsCount: number;
  };
  upcomingMeetings: MeetingRecord[];
  recentMeetings: MeetingRecord[];
  recentNotes: AiNoteRecord[];
  sharedFiles: SharedFileRecord[];
  notifications: NotificationRecord[];
}

export function OverviewView({
  user,
  onNavigate,
  onStartInstant,
  onOpenSchedule,
  onJoinCode,
  onOpenMeeting,
  onOpenNote,
  notify,
}: {
  user: UserProfile;
  onNavigate: (section: AppSection) => void;
  onStartInstant: () => Promise<void>;
  onOpenSchedule: () => void;
  onJoinCode: (code: string) => Promise<void>;
  onOpenMeeting: (code: string) => void;
  onOpenNote: (meetingId: string) => void;
  notify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [joinInput, setJoinInput] = useState('');
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiFetch<OverviewData>('/api/overview')
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleJoinSubmit(e: FormEvent) {
    e.preventDefault();
    if (!joinInput.trim()) return;
    setJoining(true);
    try {
      await onJoinCode(joinInput.trim());
      setJoinInput('');
    } finally {
      setJoining(false);
    }
  }

  function copyCode(code: string) {
    navigator.clipboard?.writeText(code).catch(() => {});
    notify(`Copied meeting code ${code}`, 'info');
  }

  const firstName = user.name.split(/\s+/)[0] || user.name;

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-24 rounded-xl bg-[var(--surface)] border border-[var(--border)]" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-xl bg-[var(--surface)] border border-[var(--border)]" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 h-72 rounded-xl bg-[var(--surface)] border border-[var(--border)]" />
          <div className="h-72 rounded-xl bg-[var(--surface)] border border-[var(--border)]" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-6 text-sm text-[var(--danger-fg)]">
        {error || 'Unable to load workspace overview.'}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Welcome & Primary Actions */}
      <section className="flex flex-col xl:flex-row xl:items-end justify-between gap-6 pb-7 border-b border-[var(--border)]">
        <div>
          <p className="text-xs text-[var(--fg-secondary)] mb-1.5">
            Workspace overview · {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
          </p>
          <h1 className="text-3xl sm:text-[34px] font-bold tracking-tight text-[var(--fg)]">
            Good to see you, {firstName}.
          </h1>
          <p className="text-sm text-[var(--fg-secondary)] mt-1.5 max-w-xl">
            Start an encrypted video room, join with a code, or review your team’s latest approved AI meeting notes.
          </p>
        </div>

        <div className="flex flex-wrap xl:flex-nowrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onStartInstant}
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] font-semibold text-sm px-4 py-2.5 hover:bg-[var(--primary-btn-hover)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Video className="h-4 w-4" />
            New meeting
          </button>

          <button
            type="button"
            onClick={onOpenSchedule}
            className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-[var(--fg)] font-medium text-sm px-4 py-2.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <CalendarPlus className="h-4 w-4 text-[var(--fg)]" />
            Schedule
          </button>

          <form onSubmit={handleJoinSubmit} className="flex items-center gap-2">
            <label htmlFor="overview-join-code" className="sr-only">
              Meeting code
            </label>
            <input
              id="overview-join-code"
              type="text"
              value={joinInput}
              onChange={(e) => setJoinInput(e.target.value)}
              placeholder="Enter code"
              className="w-36 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm font-mono text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
            />
            <button
              type="submit"
              disabled={joining || !joinInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] hover:bg-[var(--surface-hover)] text-[var(--fg)] text-sm font-medium px-3.5 py-2.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <LogIn className="h-4 w-4" />
              Join
            </button>
          </form>
        </div>
      </section>

      {/* Single-Level Metrics Row */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Upcoming meetings', value: data.stats.upcomingCount, sub: 'Scheduled & live', target: 'meetings' as AppSection },
          { label: 'AI meeting notes', value: data.stats.notesCount, sub: 'Saved reports', target: 'notes' as AppSection },
          { label: 'Open action items', value: data.stats.openActionItems, sub: 'Pending follow-up', target: 'notes' as AppSection },
          {
            label: 'Shared files',
            value: data.stats.filesCount,
            sub: `${data.stats.whiteboardsCount} ${data.stats.whiteboardsCount === 1 ? 'whiteboard' : 'whiteboards'}`,
            target: 'files' as AppSection,
          },
        ].map((metric) => (
          <button
            key={metric.label}
            type="button"
            onClick={() => onNavigate(metric.target)}
            className="text-left rounded-xl border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] p-5 transition-colors cursor-pointer"
          >
            <p className="text-xs text-[var(--fg-secondary)]">{metric.label}</p>
            <p className="mt-2 font-[Plus_Jakarta_Sans] text-3xl font-bold text-[var(--fg)] tabular-nums">
              {metric.value}
            </p>
            <p className="mt-1 text-xs text-[var(--fg-muted)]">{metric.sub}</p>
          </button>
        ))}
      </section>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Upcoming & Recent Meetings */}
        <section className="xl:col-span-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
            <h2 className="text-base font-semibold text-[var(--fg)]">Upcoming meetings</h2>
            <button
              type="button"
              onClick={() => onNavigate('meetings')}
              className="text-xs text-[var(--fg)] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              View all
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {data.upcomingMeetings.length === 0 ? (
            <div className="px-6 py-10 text-center">
              <p className="text-sm text-[var(--fg-secondary)]">No upcoming meetings scheduled.</p>
              <button
                type="button"
                onClick={onOpenSchedule}
                className="mt-3 text-xs font-medium text-[var(--fg)] hover:underline cursor-pointer"
              >
                Schedule your first meeting
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {data.upcomingMeetings.map((m) => (
                <div
                  key={m.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-6 py-4 hover:bg-[var(--surface-muted)] transition-colors"
                >
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-[var(--fg)] truncate">{m.title}</h3>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--fg-secondary)]">
                      <span className="font-mono tabular-nums text-[var(--fg)]">{m.code}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {m.scheduledAt
                          ? new Date(m.scheduledAt).toLocaleString('en-US', {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : 'Unscheduled'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{m.durationMinutes} min</span>
                      <span aria-hidden="true">·</span>
                      <span className={m.status === 'live' ? 'text-[var(--fg)] font-medium' : ''}>
                        {m.status === 'live' ? 'Live now' : 'Scheduled'}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => copyCode(m.code)}
                      className="p-2 rounded-lg border border-[var(--border)] text-[var(--fg-secondary)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] cursor-pointer"
                      aria-label={`Copy code for ${m.title}`}
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenMeeting(m.code)}
                      className="rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold px-3.5 py-2 hover:bg-[var(--primary-btn-hover)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {m.status === 'live' ? 'Rejoin' : 'Start room'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Recent Meetings Sub-list */}
          {data.recentMeetings.length > 0 && (
            <div className="border-t border-[var(--border)]">
              <div className="px-6 py-3 bg-[var(--surface-muted)] text-xs font-medium text-[var(--fg-muted)]">
                Recent meetings
              </div>
              <div className="divide-y divide-[var(--border)]">
                {data.recentMeetings.slice(0, 3).map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-4 px-6 py-3.5">
                    <div className="min-w-0">
                      <p className="text-sm text-[var(--fg)] truncate">{m.title}</p>
                      <p className="text-xs text-[var(--fg-muted)] mt-0.5 tabular-nums">
                        {m.code} · {m.durationMinutes} min · Ended
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenNote(m.id)}
                      className="text-xs text-[var(--fg)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Open notes
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Notifications & Activity Column */}
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] flex flex-col">
          <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
            <h2 className="text-base font-semibold text-[var(--fg)]">Activity & notifications</h2>
            <button
              type="button"
              onClick={() => onNavigate('notifications')}
              className="text-xs text-[var(--fg)] hover:underline cursor-pointer"
            >
              All
            </button>
          </div>
          <div className="divide-y divide-[var(--border)] flex-1">
            {data.notifications.length === 0 ? (
              <p className="px-6 py-8 text-sm text-[var(--fg-muted)]">No recent activity yet.</p>
            ) : (
              data.notifications.slice(0, 5).map((n) => (
                <div key={n.id} className="px-6 py-4">
                  <div className="flex items-start justify-between gap-2">
                    <p className={`text-sm font-medium ${n.read ? 'text-[var(--fg-secondary)]' : 'text-[var(--fg)]'}`}>
                      {n.title}
                    </p>
                    {!n.read && (
                      <span className="text-[11px] font-medium text-[var(--fg)] shrink-0">New</span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--fg-muted)] mt-1 leading-relaxed">{n.body}</p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Bottom Row: AI Notes & Shared Files */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
            <h2 className="text-base font-semibold text-[var(--fg)] inline-flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[var(--fg)]" />
              Recent AI meeting notes
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('notes')}
              className="text-xs text-[var(--fg)] hover:underline cursor-pointer"
            >
              Open workspace
            </button>
          </div>
          {data.recentNotes.length === 0 ? (
            <p className="px-6 py-8 text-sm text-[var(--fg-muted)]">
              Generate your first meeting summary from any meeting room or notes workspace.
            </p>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {data.recentNotes.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onOpenNote(n.meetingId)}
                  className="w-full text-left px-6 py-4 hover:bg-[var(--surface-muted)] transition-colors cursor-pointer"
                >
                  <p className="text-sm font-semibold text-[var(--fg)] truncate">
                    {n.meetingTitle || 'Meeting report'}
                  </p>
                  <p className="text-xs text-[var(--fg-secondary)] mt-1 line-clamp-2">{n.executiveSummary}</p>
                  <p className="text-xs text-[var(--fg-muted)] mt-2">
                    {n.status === 'approved'
                      ? 'Approved'
                      : n.status === 'shared'
                        ? 'Shared'
                        : 'Draft'}
                    {' · '}
                    {n.uncertainFlags?.length || 0} flagged for review
                  </p>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
            <h2 className="text-base font-semibold text-[var(--fg)] inline-flex items-center gap-2">
              <FolderOpen className="h-4 w-4 text-[var(--fg)]" />
              Shared files
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('files')}
              className="text-xs text-[var(--fg)] hover:underline cursor-pointer"
            >
              Manage files
            </button>
          </div>
          {data.sharedFiles.length === 0 ? (
            <p className="px-6 py-8 text-sm text-[var(--fg-muted)]">No shared documents yet.</p>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {data.sharedFiles.map((f) => (
                <div key={f.id} className="flex items-center justify-between gap-3 px-6 py-3.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <FileText className="h-4 w-4 text-[var(--fg-secondary)] shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm text-[var(--fg)] truncate">{f.originalName}</p>
                      <p className="text-xs text-[var(--fg-muted)] tabular-nums">
                        {formatFileSize(f.sizeBytes)} · {f.visibility}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('files')}
                    className="text-xs text-[var(--fg)] hover:underline shrink-0 cursor-pointer"
                  >
                    Open
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
