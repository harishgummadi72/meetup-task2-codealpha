import { useEffect, useState } from 'react';
import { CalendarPlus, Copy, Search, Sparkles, Trash2, Video } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { MeetingRecord } from '../types/meetup';

export function MeetingsView({
  onStartInstant,
  onOpenSchedule,
  onOpenMeeting,
  onOpenNote,
  notify,
  refreshKey,
}: {
  onStartInstant: () => Promise<void>;
  onOpenSchedule: () => void;
  onOpenMeeting: (code: string) => void;
  onOpenNote: (meetingId: string) => void;
  notify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  refreshKey: number;
}) {
  const [meetings, setMeetings] = useState<MeetingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'scheduled' | 'live' | 'ended'>('all');

  async function load() {
    setLoading(true);
    try {
      const res = await apiFetch<{ meetings: MeetingRecord[] }>('/api/meetings');
      setMeetings(res.meetings);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to load meetings.', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [refreshKey]);

  async function handleDelete(m: MeetingRecord) {
    try {
      await apiFetch(`/api/meetings/${m.id}`, { method: 'DELETE' });
      setMeetings((prev) => prev.filter((item) => item.id !== m.id));
      notify(`Deleted "${m.title}".`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to delete meeting.', 'error');
    }
  }

  const filtered = meetings.filter((m) => {
    if (filter !== 'all' && m.status !== filter) return false;
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      return m.title.toLowerCase().includes(q) || m.code.toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--fg)]">Meetings</h1>
          <p className="text-sm text-[var(--fg-secondary)] mt-1">
            Create instant rooms, schedule upcoming calls, and revisit past transcripts.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenSchedule}
            className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-muted)] text-sm font-medium text-[var(--fg)] px-4 py-2.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <CalendarPlus className="h-4 w-4 text-[var(--fg)]" />
            Schedule
          </button>
          <button
            type="button"
            onClick={onStartInstant}
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-sm font-semibold px-4 py-2.5 hover:bg-[var(--primary-btn-hover)] cursor-pointer whitespace-nowrap shrink-0"
          >
            <Video className="h-4 w-4" />
            New meeting
          </button>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[var(--surface)] border border-[var(--border)] self-start">
          {(['all', 'scheduled', 'live', 'ended'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                filter === tab
                  ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]'
                  : 'text-[var(--fg-secondary)] hover:text-[var(--fg)]'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="h-4 w-4 text-[var(--fg-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <label htmlFor="meetings-search" className="sr-only">
            Search meetings
          </label>
          <input
            id="meetings-search"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search title or code..."
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] pl-9 pr-3 py-2 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
          />
        </div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3 animate-pulse">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-12 rounded-lg bg-[var(--surface-muted)]" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-sm text-[var(--fg-secondary)]">No meetings match your current view.</p>
            <button
              type="button"
              onClick={onOpenSchedule}
              className="mt-3 text-sm font-medium text-[var(--fg)] hover:underline cursor-pointer"
            >
              Schedule a meeting
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--border)] text-xs font-medium text-[var(--fg-muted)]">
                  <th className="py-3 px-5">Meeting</th>
                  <th className="py-3 px-4">Code</th>
                  <th className="py-3 px-4">Schedule</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)] text-sm">
                {filtered.map((m) => (
                  <tr key={m.id} className="hover:bg-[var(--surface-muted)] transition-colors">
                    <td className="py-3.5 px-5 min-w-[220px]">
                      <p className="font-medium text-[var(--fg)]">{m.title}</p>
                      <p className="text-xs text-[var(--fg-muted)] mt-0.5 tabular-nums">
                        {m.participantCount ?? 1} participants · {m.durationMinutes} min
                      </p>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-[var(--fg)] tabular-nums whitespace-nowrap">
                      {m.code}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[var(--fg-secondary)] tabular-nums whitespace-nowrap">
                      {m.scheduledAt
                        ? new Date(m.scheduledAt).toLocaleString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : 'On demand'}
                    </td>
                    <td className="py-3.5 px-4 text-xs whitespace-nowrap">
                      <span
                        className={
                          m.status === 'live'
                            ? 'text-[var(--fg)] font-medium'
                            : m.status === 'ended'
                              ? 'text-[var(--fg-muted)]'
                              : 'text-[var(--fg-secondary)]'
                        }
                      >
                        {m.status === 'live' ? 'Live' : m.status === 'ended' ? 'Ended' : 'Scheduled'}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(m.code).catch(() => {});
                            notify(`Copied ${m.code}`, 'info');
                          }}
                          className="p-2 rounded-lg text-[var(--fg-secondary)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] cursor-pointer"
                          aria-label={`Copy code for ${m.title}`}
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenNote(m.id)}
                          className="p-2 rounded-lg text-[var(--fg-secondary)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] cursor-pointer"
                          aria-label={`Open AI notes for ${m.title}`}
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenMeeting(m.code)}
                          className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] hover:border-[var(--border-strong)] text-xs font-medium text-[var(--fg)] px-3 py-1.5 cursor-pointer"
                        >
                          {m.status === 'ended' ? 'Reopen' : 'Join'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(m)}
                          className="p-2 rounded-lg text-[var(--fg-muted)] hover:text-[var(--danger-fg)] hover:bg-[var(--danger-bg)] cursor-pointer"
                          aria-label={`Delete ${m.title}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
