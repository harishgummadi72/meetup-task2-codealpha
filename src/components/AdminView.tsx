import { useEffect, useState } from 'react';
import { Shield, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFileSize } from '../utils/meetupLogic';

interface AdminPayload {
  analytics: {
    totalUsers: number;
    activeUsers: number;
    totalMeetings: number;
    liveMeetings: number;
    aiNotesGenerated: number;
    filesStored: number;
    storageBytes: number;
    openReports: number;
  };
  users: Array<{
    id: string;
    name: string;
    email: string;
    role: string;
    status: string;
    authProvider: string;
    createdAt: string;
  }>;
  meetings: Array<{
    id: string;
    code: string;
    title: string;
    status: string;
    durationMinutes: number;
    createdAt: string;
  }>;
  auditLogs: Array<{
    id: string;
    actorEmail: string;
    action: string;
    resourceType: string;
    createdAt: string;
  }>;
  reports: Array<{
    id: string;
    reporterEmail: string;
    targetType: string;
    targetId: string | null;
    reason: string;
    status: string;
    createdAt: string;
  }>;
  health: {
    uptimeSeconds: number;
    database: string;
    realtimeSockets: number;
  };
}

export function AdminView({
  notify,
}: {
  notify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [data, setData] = useState<AdminPayload | null>(null);
  const [tab, setTab] = useState<'users' | 'meetings' | 'audit' | 'reports'>('users');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    setLoading(true);
    try {
      const res = await apiFetch<AdminPayload>('/api/admin/overview');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Administrator access required.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function updateUser(id: string, patch: { role?: string; status?: string }) {
    try {
      await apiFetch(`/api/admin/users/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      notify('User updated.', 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Update failed.', 'error');
    }
  }

  async function deleteMeeting(id: string) {
    try {
      await apiFetch(`/api/admin/meetings/${id}`, { method: 'DELETE' });
      notify('Meeting removed.', 'info');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to remove meeting.', 'error');
    }
  }

  async function updateReport(id: string, status: string) {
    try {
      await apiFetch(`/api/admin/reports/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      notify('Report status updated.', 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update report.', 'error');
    }
  }

  if (loading) {
    return <div className="py-12 text-center text-sm text-[var(--fg-secondary)]">Loading admin console...</div>;
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-6 text-sm text-[var(--danger-fg)]">
        {error || 'Unable to load admin console.'}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--fg)] inline-flex items-center gap-2">
            <Shield className="h-5 w-5 text-[var(--fg)]" />
            Admin console
          </h1>
          <p className="text-sm text-[var(--fg-secondary)] mt-1">
            Role-protected workspace analytics, account moderation, and security audit trail.
          </p>
        </div>
        <div className="text-right text-xs text-[var(--fg-muted)] tabular-nums hidden sm:block">
          <p>Uptime: {Math.floor(data.health.uptimeSeconds / 60)}m</p>
          <p>Active sockets: {data.health.realtimeSockets}</p>
        </div>
      </div>

      {/* Analytics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Users', value: data.analytics.totalUsers, sub: `${data.analytics.activeUsers} active` },
          { label: 'Meetings', value: data.analytics.totalMeetings, sub: `${data.analytics.liveMeetings} live` },
          { label: 'AI notes', value: data.analytics.aiNotesGenerated, sub: 'Reports saved' },
          { label: 'Storage', value: formatFileSize(data.analytics.storageBytes), sub: `${data.analytics.filesStored} files · ${data.analytics.openReports} open reports` },
        ].map((m) => (
          <div key={m.label} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <p className="text-xs text-[var(--fg-secondary)]">{m.label}</p>
            <p className="mt-2 text-2xl font-bold text-[var(--fg)] tabular-nums">{m.value}</p>
            <p className="mt-1 text-xs text-[var(--fg-muted)]">{m.sub}</p>
          </div>
        ))}
      </div>

      {/* Tab Selector */}
      <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[var(--surface)] border border-[var(--border)]">
        {(['users', 'meetings', 'audit', 'reports'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md capitalize cursor-pointer ${
              tab === t ? 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)]' : 'text-[var(--fg-secondary)] hover:text-[var(--fg)]'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
        {tab === 'users' && (
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-xs font-medium text-[var(--fg-muted)]">
                <th className="py-3 px-5">User</th>
                <th className="py-3 px-4">Provider</th>
                <th className="py-3 px-4">Role</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-5 text-right">Joined</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {data.users.map((u) => (
                <tr key={u.id}>
                  <td className="py-3 px-5">
                    <p className="font-medium text-[var(--fg)]">{u.name}</p>
                    <p className="text-xs text-[var(--fg-muted)]">{u.email}</p>
                  </td>
                  <td className="py-3 px-4 text-xs text-[var(--fg-secondary)] capitalize">{u.authProvider}</td>
                  <td className="py-3 px-4">
                    <select
                      aria-label={`Role for ${u.email}`}
                      value={u.role}
                      onChange={(e) => updateUser(u.id, { role: e.target.value })}
                      className="rounded border border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--fg)] px-2 py-1"
                    >
                      <option value="user">User</option>
                      <option value="host">Host</option>
                      <option value="admin">Admin</option>
                    </select>
                  </td>
                  <td className="py-3 px-4">
                    <select
                      aria-label={`Status for ${u.email}`}
                      value={u.status}
                      onChange={(e) => updateUser(u.id, { status: e.target.value })}
                      className="rounded border border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--fg)] px-2 py-1"
                    >
                      <option value="active">Active</option>
                      <option value="suspended">Suspended</option>
                    </select>
                  </td>
                  <td className="py-3 px-5 text-right text-xs text-[var(--fg-muted)] tabular-nums">
                    {new Date(u.createdAt).toLocaleDateString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'meetings' && (
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-xs font-medium text-[var(--fg-muted)]">
                <th className="py-3 px-5">Meeting</th>
                <th className="py-3 px-4">Code</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-5 text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {data.meetings.map((m) => (
                <tr key={m.id}>
                  <td className="py-3 px-5 text-[var(--fg)]">{m.title}</td>
                  <td className="py-3 px-4 font-mono text-xs text-[var(--fg)]">{m.code}</td>
                  <td className="py-3 px-4 text-xs text-[var(--fg-secondary)] capitalize">{m.status}</td>
                  <td className="py-3 px-5 text-right">
                    <button
                      type="button"
                      onClick={() => deleteMeeting(m.id)}
                      aria-label={`Remove meeting ${m.title}`}
                      className="p-1.5 text-[var(--fg-muted)] hover:text-[var(--danger-fg)] hover:bg-[var(--danger-bg)] rounded-lg cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'audit' && (
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-xs font-medium text-[var(--fg-muted)]">
                <th className="py-3 px-5">Action</th>
                <th className="py-3 px-4">Actor</th>
                <th className="py-3 px-4">Resource</th>
                <th className="py-3 px-5 text-right">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {data.auditLogs.map((l) => (
                <tr key={l.id}>
                  <td className="py-3 px-5 font-mono text-xs text-[var(--fg)]">{l.action}</td>
                  <td className="py-3 px-4 text-xs text-[var(--fg)]">{l.actorEmail}</td>
                  <td className="py-3 px-4 text-xs text-[var(--fg-secondary)]">{l.resourceType}</td>
                  <td className="py-3 px-5 text-right text-xs text-[var(--fg-muted)] tabular-nums">
                    {new Date(l.createdAt).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'reports' && (
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-xs font-medium text-[var(--fg-muted)]">
                <th className="py-3 px-5">Reason</th>
                <th className="py-3 px-4">Reporter</th>
                <th className="py-3 px-4">Target</th>
                <th className="py-3 px-5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {data.reports.map((r) => (
                <tr key={r.id}>
                  <td className="py-3 px-5 text-[var(--fg)]">{r.reason}</td>
                  <td className="py-3 px-4 text-xs text-[var(--fg-secondary)]">{r.reporterEmail}</td>
                  <td className="py-3 px-4 text-xs text-[var(--fg-muted)]">
                    {r.targetType} {r.targetId ? `(${r.targetId})` : ''}
                  </td>
                  <td className="py-3 px-5 text-right">
                    <select
                      aria-label={`Status for report ${r.reason}`}
                      value={r.status}
                      onChange={(e) => updateReport(r.id, e.target.value)}
                      className="rounded border border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--fg)] px-2 py-1"
                    >
                      <option value="open">Open</option>
                      <option value="reviewing">Reviewing</option>
                      <option value="resolved">Resolved</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
