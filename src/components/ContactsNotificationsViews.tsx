import { useEffect, useState } from 'react';
import { Bell, CheckCheck, Copy, Video } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { NotificationRecord } from '../types/meetup';
import { UserAvatar } from './BrandMark';

interface ContactRow {
  id: string;
  name: string;
  email: string;
  title: string;
  department: string;
  avatarUrl: string | null;
  role: string;
  status: string;
}

export function ContactsView({
  onStartInstant,
  notify,
}: {
  onStartInstant: () => Promise<void>;
  notify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch<{ contacts: ContactRow[] }>('/api/contacts')
      .then((res) => setContacts(res.contacts))
      .catch((err) => notify(err instanceof Error ? err.message : 'Unable to load contacts.', 'error'))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--fg)]">Contacts</h1>
          <p className="text-sm text-[var(--fg-secondary)] mt-1">
            Team members registered in this Meetup workspace.
          </p>
        </div>
        <button
          type="button"
          onClick={onStartInstant}
          className="inline-flex items-center gap-2 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-sm font-semibold px-4 py-2.5 cursor-pointer whitespace-nowrap shrink-0"
        >
          <Video className="h-4 w-4" />
          Start meeting
        </button>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 animate-pulse">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-28 rounded-xl bg-[var(--surface)] border border-[var(--border)]" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {contacts.map((c) => (
            <div
              key={c.id}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <UserAvatar name={c.name} src={c.avatarUrl} size="lg" />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--fg)] truncate">{c.name}</p>
                  <p className="text-xs text-[var(--fg-secondary)] truncate">{c.title}</p>
                  <p className="text-xs text-[var(--fg-muted)] truncate mt-0.5">{c.email}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(c.email).catch(() => {});
                  notify(`Copied ${c.email}`, 'info');
                }}
                aria-label={`Copy email for ${c.name}`}
                className="p-2 rounded-lg border border-[var(--border)] text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer shrink-0"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function NotificationsView({
  notifications,
  onMarkRead,
  onMarkAllRead,
  onOpenLink,
}: {
  notifications: NotificationRecord[];
  onMarkRead: (id: string) => Promise<void>;
  onMarkAllRead: () => Promise<void>;
  onOpenLink: (linkPath: string | null) => void;
}) {
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const filtered = filter === 'unread' ? notifications.filter((n) => !n.read) : notifications;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--fg)]">Notifications</h1>
          <p className="text-sm text-[var(--fg-secondary)] mt-1">
            Updates for shared AI notes, upcoming meetings, and workspace activity.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[var(--surface)] border border-[var(--border)]">
            {(['all', 'unread'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize cursor-pointer ${
                  filter === tab ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]' : 'text-[var(--fg-secondary)]'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onMarkAllRead}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--fg)] hover:border-[var(--border-strong)] cursor-pointer whitespace-nowrap shrink-0"
          >
            <CheckCheck className="h-3.5 w-3.5 text-[var(--fg)]" />
            Mark all read
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border)]">
        {filtered.length === 0 ? (
          <div className="p-12 text-center">
            <Bell className="h-6 w-6 text-[var(--fg-muted)] mx-auto mb-2" />
            <p className="text-sm text-[var(--fg-secondary)]">You are all caught up.</p>
          </div>
        ) : (
          filtered.map((n) => (
            <div
              key={n.id}
              className={`px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                n.read ? '' : 'bg-[var(--surface-muted)]'
              }`}
            >
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[var(--fg)]">
                  {n.title}{' '}
                  {!n.read && <span className="text-xs font-normal text-[var(--fg)]">· Unread</span>}
                </p>
                <p className="text-xs text-[var(--fg-secondary)]">{n.body}</p>
                <p className="text-[11px] text-[var(--fg-muted)] tabular-nums">
                  {new Date(n.createdAt).toLocaleString()}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {n.linkPath && (
                  <button
                    type="button"
                    onClick={() => onOpenLink(n.linkPath)}
                    className="rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold px-3 py-1.5 cursor-pointer"
                  >
                    Open
                  </button>
                )}
                {!n.read && (
                  <button
                    type="button"
                    onClick={() => onMarkRead(n.id)}
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
                  >
                    Mark read
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
