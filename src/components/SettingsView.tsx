import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Building2, Flag, LogOut, MailCheck, MonitorSmartphone, Plus, Trash2, UserPlus } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { ThemeToggle } from './ThemeToggle';
import type {
  ActiveSessionRecord,
  UserProfile,
  WorkspaceInviteRecord,
  WorkspaceMemberRecord,
  WorkspaceSummary,
} from '../types/meetup';

function formatDeviceLabel(ua: string | null): string {
  if (!ua) return 'Browser session';
  const browser = ua.includes('Edg/')
    ? 'Edge'
    : ua.includes('Chrome/')
      ? 'Chrome'
      : ua.includes('Firefox/')
        ? 'Firefox'
        : ua.includes('Safari/')
          ? 'Safari'
          : 'Client';
  const os = ua.includes('Windows')
    ? 'Windows'
    : ua.includes('Mac OS X')
      ? 'macOS'
      : ua.includes('Linux')
        ? 'Linux'
        : ua.includes('Android')
          ? 'Android'
          : ua.includes('iPhone') || ua.includes('iPad')
            ? 'iOS'
            : 'Device';
  return `${browser} on ${os}`;
}

export function SettingsView({
  user,
  workspaces = [],
  activeWorkspaceId,
  onWorkspacesChanged,
  onUserUpdated,
  notify,
  onForceSignedOut,
}: {
  user: UserProfile;
  workspaces?: WorkspaceSummary[];
  activeWorkspaceId?: string | null;
  onWorkspacesChanged?: (list: WorkspaceSummary[], selectId?: string) => void;
  onUserUpdated: (user: UserProfile) => void;
  notify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  onForceSignedOut?: () => void;
}) {
  const [name, setName] = useState(user.name);
  const [title, setTitle] = useState(user.title);
  const [department, setDepartment] = useState(user.department);
  const [saving, setSaving] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [sessions, setSessions] = useState<ActiveSessionRecord[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);

  const [reportReason, setReportReason] = useState('');
  const [reportDetails, setReportDetails] = useState('');
  const [reportTarget, setReportTarget] = useState<'meeting' | 'user' | 'file' | 'note'>('meeting');

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaces[0] ?? null;
  const [wsMembers, setWsMembers] = useState<WorkspaceMemberRecord[]>([]);
  const [wsInvites, setWsInvites] = useState<WorkspaceInviteRecord[]>([]);
  const [newWsName, setNewWsName] = useState('');
  const [wsRetention, setWsRetention] = useState(90);
  const [wsTranscriptRetention, setWsTranscriptRetention] = useState(90);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'member' | 'admin' | 'guest'>('member');
  const [acceptToken, setAcceptToken] = useState('');
  const [wsBusy, setWsBusy] = useState(false);

  const loadWorkspaceMembers = useCallback(async (wsId: string | undefined) => {
    if (!wsId) {
      setWsMembers([]);
      setWsInvites([]);
      return;
    }
    try {
      const res = await apiFetch<{ members: WorkspaceMemberRecord[]; invitations: WorkspaceInviteRecord[] }>(
        `/api/workspaces/${wsId}/members`,
      );
      setWsMembers(res.members);
      setWsInvites(res.invitations);
    } catch {
      setWsMembers([]);
      setWsInvites([]);
    }
  }, []);

  useEffect(() => {
    if (activeWorkspace) {
      setWsRetention(activeWorkspace.retentionDays || 90);
      setWsTranscriptRetention(activeWorkspace.transcriptRetentionDays || 90);
      void loadWorkspaceMembers(activeWorkspace.id);
    }
  }, [activeWorkspace?.id, activeWorkspace?.retentionDays, activeWorkspace?.transcriptRetentionDays, loadWorkspaceMembers]);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await apiFetch<{ sessions: ActiveSessionRecord[] }>('/api/auth/sessions');
      setSessions(res.sessions);
    } catch {
      // Keep UI quiet on transient failure
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name, title, department }),
      });
      onUserUpdated(res.user);
      notify('Profile saved.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save profile.', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      notify('Password updated and other sessions revoked.', 'success');
      void loadSessions();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to change password.', 'error');
    }
  }

  async function handleResendVerification() {
    setVerifyBusy(true);
    try {
      const res = await apiFetch<{ message: string; verificationPreviewToken?: string }>(
        '/api/auth/resend-verification',
        { method: 'POST' },
      );
      if (res.verificationPreviewToken) {
        setVerifyCode(res.verificationPreviewToken);
        notify(`Verification code ready: ${res.verificationPreviewToken}`, 'info');
      } else {
        notify(res.message, 'info');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to resend verification code.', 'error');
    } finally {
      setVerifyBusy(false);
    }
  }

  async function handleVerifyEmail(e: FormEvent) {
    e.preventDefault();
    if (!verifyCode.trim()) return;
    setVerifyBusy(true);
    try {
      await apiFetch('/api/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: verifyCode.trim() }),
      });
      setVerifyCode('');
      onUserUpdated({ ...user, emailVerified: true });
      notify('Email address verified.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Verification failed.', 'error');
    } finally {
      setVerifyBusy(false);
    }
  }

  async function revokeSession(sess: ActiveSessionRecord) {
    try {
      await apiFetch(`/api/auth/sessions/${sess.id}`, { method: 'DELETE' });
      if (sess.current) {
        notify('Current session revoked.', 'info');
        onForceSignedOut?.();
        return;
      }
      setSessions((prev) => prev.filter((item) => item.id !== sess.id));
      notify('Session revoked.', 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to revoke session.', 'error');
    }
  }

  async function logoutAllSessions() {
    try {
      await apiFetch('/api/auth/logout-all', { method: 'POST' });
      notify('All active sessions revoked.', 'info');
      onForceSignedOut?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to sign out all devices.', 'error');
    }
  }

  async function handleCreateWorkspace(e: FormEvent) {
    e.preventDefault();
    if (!newWsName.trim()) return;
    setWsBusy(true);
    try {
      const res = await apiFetch<{ workspace: WorkspaceSummary }>('/api/workspaces', {
        method: 'POST',
        body: JSON.stringify({ name: newWsName.trim() }),
      });
      setNewWsName('');
      const refreshed = await apiFetch<{ workspaces: WorkspaceSummary[] }>('/api/workspaces');
      onWorkspacesChanged?.(refreshed.workspaces, res.workspace.id);
      notify(`Created workspace "${res.workspace.name}".`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create workspace.', 'error');
    } finally {
      setWsBusy(false);
    }
  }

  async function handleSaveRetention(e: FormEvent) {
    e.preventDefault();
    if (!activeWorkspace) return;
    setWsBusy(true);
    try {
      await apiFetch(`/api/workspaces/${activeWorkspace.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          retentionDays: Number(wsRetention) || 90,
          transcriptRetentionDays: Number(wsTranscriptRetention) || 90,
        }),
      });
      const refreshed = await apiFetch<{ workspaces: WorkspaceSummary[] }>('/api/workspaces');
      onWorkspacesChanged?.(refreshed.workspaces, activeWorkspace.id);
      notify('Workspace retention policies updated.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update retention policy.', 'error');
    } finally {
      setWsBusy(false);
    }
  }

  async function handleInviteMember(e: FormEvent) {
    e.preventDefault();
    if (!activeWorkspace || !inviteEmail.trim()) return;
    setWsBusy(true);
    try {
      const res = await apiFetch<{ invitation: WorkspaceInviteRecord; previewInviteToken?: string }>(
        `/api/workspaces/${activeWorkspace.id}/invitations`,
        {
          method: 'POST',
          body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
        },
      );
      setInviteEmail('');
      await loadWorkspaceMembers(activeWorkspace.id);
      if (res.previewInviteToken) {
        setAcceptToken(res.previewInviteToken);
        notify(`Invitation created. Preview token copied to accept field.`, 'success');
      } else {
        notify(`Invitation sent to ${res.invitation.email}.`, 'success');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to invite member.', 'error');
    } finally {
      setWsBusy(false);
    }
  }

  async function handleAcceptInvite(e: FormEvent) {
    e.preventDefault();
    if (!acceptToken.trim()) return;
    setWsBusy(true);
    try {
      const res = await apiFetch<{ workspace: WorkspaceSummary | null }>('/api/workspaces/invitations/accept', {
        method: 'POST',
        body: JSON.stringify({ token: acceptToken.trim() }),
      });
      setAcceptToken('');
      const refreshed = await apiFetch<{ workspaces: WorkspaceSummary[] }>('/api/workspaces');
      onWorkspacesChanged?.(refreshed.workspaces, res.workspace?.id);
      notify('Joined workspace.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to accept invitation.', 'error');
    } finally {
      setWsBusy(false);
    }
  }

  async function submitReport(e: FormEvent) {
    e.preventDefault();
    if (!reportReason.trim()) return;
    try {
      await apiFetch('/api/reports', {
        method: 'POST',
        body: JSON.stringify({
          targetType: reportTarget,
          reason: reportReason.trim(),
          details: reportDetails.trim(),
        }),
      });
      setReportReason('');
      setReportDetails('');
      notify('Abuse report submitted to workspace administrators.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to submit report.', 'error');
    }
  }

  return (
    <div className="space-y-8 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[var(--fg)]">Settings</h1>
        <p className="text-sm text-[var(--fg-secondary)] mt-1">
          Manage your appearance, profile, workspaces, active sessions, and account security.
        </p>
      </div>

      {/* Appearance Theme Selector */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[var(--fg)]">Appearance</h2>
          <p className="text-xs text-[var(--fg-secondary)] mt-1">
            Choose between a bright light workspace or a low-glare dark workspace.
          </p>
        </div>
        <ThemeToggle variant="segmented" className="self-start sm:self-auto" />
      </section>

      {/* Profile Form */}
      <form
        onSubmit={saveProfile}
        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--fg)]">Profile</h2>
          <span className="text-xs text-[var(--fg-secondary)] inline-flex items-center gap-1.5">
            <MailCheck className={`h-3.5 w-3.5 ${user.emailVerified ? 'text-[var(--fg)]' : 'text-[var(--fg-muted)]'}`} />
            {user.emailVerified ? 'Email verified' : 'Verification pending'}
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="set-name" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
              Full name
            </label>
            <input
              id="set-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm text-[var(--fg)]"
            />
          </div>
          <div>
            <label htmlFor="set-email" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
              Email address
            </label>
            <input
              id="set-email"
              type="text"
              disabled
              value={user.email}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm text-[var(--fg-muted)]"
            />
          </div>
          <div>
            <label htmlFor="set-title" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
              Role title
            </label>
            <input
              id="set-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm text-[var(--fg)]"
            />
          </div>
          <div>
            <label htmlFor="set-dept" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
              Department
            </label>
            <input
              id="set-dept"
              type="text"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm text-[var(--fg)]"
            />
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-sm font-semibold px-4 py-2 cursor-pointer disabled:opacity-60"
          >
            {saving ? 'Saving...' : 'Save profile'}
          </button>
        </div>
      </form>

      {/* Workspaces, Retention & Members */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[var(--fg)] inline-flex items-center gap-2">
              <Building2 className="h-4 w-4 text-[var(--fg)]" />
              Workspaces &amp; members
            </h2>
            <p className="text-xs text-[var(--fg-secondary)] mt-1">
              Meetings, whiteboards, team files, and transcripts are isolated per workspace.
            </p>
          </div>
          {activeWorkspace && (
            <span className="text-xs text-[var(--fg)] font-medium">
              Active: {activeWorkspace.name} ({activeWorkspace.role})
            </span>
          )}
        </div>

        {/* Create new workspace */}
        <form onSubmit={handleCreateWorkspace} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={newWsName}
            onChange={(e) => setNewWsName(e.target.value)}
            placeholder="New workspace name (e.g. Product Design)"
            className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-sm text-[var(--fg)]"
          />
          <button
            type="submit"
            disabled={wsBusy || newWsName.trim().length < 2}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold px-4 py-2 cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            Create workspace
          </button>
        </form>

        {/* Active workspace retention policy & member management */}
        {activeWorkspace && (
          <div className="pt-4 border-t border-[var(--border)] space-y-5">
            {(activeWorkspace.role === 'owner' || activeWorkspace.role === 'admin' || user.role === 'admin') && (
              <form onSubmit={handleSaveRetention} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div>
                  <label htmlFor="ws-retention" className="block text-xs text-[var(--fg-secondary)] mb-1">
                    Meeting retention (days)
                  </label>
                  <input
                    id="ws-retention"
                    type="number"
                    min={7}
                    max={730}
                    value={wsRetention}
                    onChange={(e) => setWsRetention(Number(e.target.value))}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)]"
                  />
                </div>
                <div>
                  <label htmlFor="ws-transcript-ret" className="block text-xs text-[var(--fg-secondary)] mb-1">
                    Transcript retention (days)
                  </label>
                  <input
                    id="ws-transcript-ret"
                    type="number"
                    min={7}
                    max={730}
                    value={wsTranscriptRetention}
                    onChange={(e) => setWsTranscriptRetention(Number(e.target.value))}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={wsBusy}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] hover:border-[var(--border-strong)] text-xs font-medium text-[var(--fg)] px-4 py-2.5 cursor-pointer disabled:opacity-50"
                >
                  Save retention policy
                </button>
              </form>
            )}

            <div className="space-y-2">
              <p className="text-xs font-medium text-[var(--fg-secondary)]">Members ({wsMembers.length})</p>
              {wsMembers.length === 0 ? (
                <p className="text-xs text-[var(--fg-muted)]">No members loaded.</p>
              ) : (
                <div className="divide-y divide-[var(--border)]">
                  {wsMembers.map((m) => (
                    <div key={m.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <p className="text-[var(--fg)] font-medium truncate">{m.name}</p>
                        <p className="text-[var(--fg-muted)] truncate">{m.email}</p>
                      </div>
                      <span className="capitalize text-[var(--fg-secondary)] shrink-0">{m.role}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {(activeWorkspace.role === 'owner' || activeWorkspace.role === 'admin' || user.role === 'admin') && (
              <form onSubmit={handleInviteMember} className="flex flex-col sm:flex-row gap-2.5 pt-2">
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="Invite teammate by email"
                  className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)]"
                />
                <select
                  aria-label="Invited role"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as 'member' | 'admin' | 'guest')}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)]"
                >
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                  <option value="guest">Guest</option>
                </select>
                <button
                  type="submit"
                  disabled={wsBusy}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--fg)] text-xs font-semibold px-4 py-2 cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  Send invite
                </button>
              </form>
            )}

            {wsInvites.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-[var(--fg-secondary)]">Pending invitations ({wsInvites.length})</p>
                {wsInvites.map((inv) => (
                  <div key={inv.id} className="flex items-center justify-between text-xs text-[var(--fg-secondary)]">
                    <span>{inv.email}</span>
                    <span className="capitalize text-[var(--fg-muted)]">
                      {inv.role} · expires {new Date(inv.expiresAt).toLocaleDateString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleAcceptInvite} className="pt-4 border-t border-[var(--border)] flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={acceptToken}
            onChange={(e) => setAcceptToken(e.target.value)}
            placeholder="Paste workspace invite token to join"
            className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs font-mono text-[var(--fg)]"
          />
          <button
            type="submit"
            disabled={wsBusy || acceptToken.trim().length < 10}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] hover:border-[var(--border-strong)] text-xs font-medium text-[var(--fg)] px-4 py-2 cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            Accept invite
          </button>
        </form>
      </section>

      {/* Email Verification Prompt */}
      {!user.emailVerified && (
        <section className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[var(--fg)]">Verify your email address</h2>
              <p className="text-xs text-[var(--fg-secondary)] mt-1">
                Confirm ownership of {user.email}. Verification codes expire after 24 hours.
              </p>
            </div>
            <button
              type="button"
              disabled={verifyBusy}
              onClick={handleResendVerification}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] hover:border-[var(--border-strong)] text-xs font-medium text-[var(--fg)] px-3.5 py-2 cursor-pointer whitespace-nowrap disabled:opacity-60"
            >
              Send verification code
            </button>
          </div>
          <form onSubmit={handleVerifyEmail} className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              value={verifyCode}
              onChange={(e) => setVerifyCode(e.target.value)}
              placeholder="Paste verification code"
              className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-sm font-mono text-[var(--fg)]"
            />
            <button
              type="submit"
              disabled={verifyBusy || !verifyCode.trim()}
              className="rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold px-4 py-2 cursor-pointer disabled:opacity-60"
            >
              Confirm code
            </button>
          </form>
        </section>
      )}

      {/* Password Change for Email Accounts */}
      {user.authProvider === 'password' && (
        <form
          onSubmit={changePassword}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4"
        >
          <div>
            <h2 className="text-base font-semibold text-[var(--fg)]">Change password</h2>
            <p className="text-xs text-[var(--fg-secondary)] mt-1">
              Passwords are stored with Argon2id hashing. Updating your password revokes all other active sessions.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="Current password"
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm text-[var(--fg)]"
            />
            <input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="New password (min 8 chars)"
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm text-[var(--fg)]"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] hover:border-[var(--border-strong)] text-sm font-medium text-[var(--fg)] px-4 py-2 cursor-pointer"
            >
              Update password
            </button>
          </div>
        </form>
      )}

      {/* Active Sessions & Revocation */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[var(--fg)] inline-flex items-center gap-2">
              <MonitorSmartphone className="h-4 w-4 text-[var(--fg)]" />
              Active sessions
            </h2>
            <p className="text-xs text-[var(--fg-secondary)] mt-1">
              HTTP-only cookie sessions expire after 24 hours of inactivity or 7 days total.
            </p>
          </div>
          <button
            type="button"
            onClick={logoutAllSessions}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--danger-border)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger-fg)] text-xs font-medium text-[var(--fg-secondary)] px-3.5 py-2 cursor-pointer whitespace-nowrap transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out all devices
          </button>
        </div>

        {loadingSessions ? (
          <div className="space-y-2 animate-pulse">
            <div className="h-12 rounded-lg bg-[var(--surface-muted)]" />
          </div>
        ) : sessions.length === 0 ? (
          <p className="text-xs text-[var(--fg-muted)]">No active sessions recorded.</p>
        ) : (
          <div className="divide-y divide-[var(--border)] max-h-80 overflow-y-auto pr-1">
            {sessions.map((sess) => (
              <div
                key={sess.id}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
              >
                <div className="min-w-0">
                  <p className="text-[var(--fg)] font-medium flex flex-wrap items-center gap-2">
                    <span>{formatDeviceLabel(sess.userAgent)}</span>
                    {sess.current && (
                      <span className="text-[11px] font-medium text-[var(--fg)]">Current</span>
                    )}
                    <span className="text-[11px] text-[var(--fg-muted)] uppercase">{sess.authMethod}</span>
                  </p>
                  <p className="text-xs text-[var(--fg-muted)] mt-0.5 tabular-nums">
                    {sess.ipPrefix ? `${sess.ipPrefix} · ` : ''}
                    Last active {new Date(sess.lastSeenAt).toLocaleString()} · Expires{' '}
                    {new Date(sess.expiresAt).toLocaleDateString()}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => revokeSession(sess)}
                  className="inline-flex items-center gap-1.5 self-start sm:self-center rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--fg-secondary)] hover:text-[var(--danger-fg)] hover:bg-[var(--danger-bg)] hover:border-[var(--danger-border)] cursor-pointer whitespace-nowrap transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Revoke
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Abuse / Moderation Reporting */}
      <form
        onSubmit={submitReport}
        className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4"
      >
        <h2 className="text-base font-semibold text-[var(--fg)] inline-flex items-center gap-2">
          <Flag className="h-4 w-4 text-[var(--fg)]" />
          Report safety or abuse concern
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <select
            aria-label="Report target type"
            value={reportTarget}
            onChange={(e) => setReportTarget(e.target.value as 'meeting' | 'user' | 'file' | 'note')}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)]"
          >
            <option value="meeting">Meeting</option>
            <option value="user">User</option>
            <option value="file">Shared file</option>
            <option value="note">Meeting note</option>
          </select>
          <input
            type="text"
            required
            value={reportReason}
            onChange={(e) => setReportReason(e.target.value)}
            placeholder="Brief reason"
            className="sm:col-span-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)]"
          />
        </div>
        <textarea
          rows={2}
          value={reportDetails}
          onChange={(e) => setReportDetails(e.target.value)}
          placeholder="Optional details for workspace administrators..."
          className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)]"
        />
        <div className="flex justify-end">
          <button
            type="submit"
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] hover:border-[var(--border-strong)] text-xs font-medium text-[var(--fg)] px-4 py-2 cursor-pointer"
          >
            Submit report
          </button>
        </div>
      </form>
    </div>
  );
}
