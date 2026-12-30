import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { AnimatePresence, motion } from 'framer-motion';
import { Bell, Menu, Plus, Video, X } from 'lucide-react';
import { ThemeToggle } from './components/ThemeToggle';
import { AdminView } from './components/AdminView';
import { AiNotesView } from './components/AiNotesView';
import { AuthView } from './components/AuthView';
import { MeetupLogo, UserAvatar } from './components/BrandMark';
import { ContactsView, NotificationsView } from './components/ContactsNotificationsViews';
import { FilesView } from './components/FilesView';
import { MeetingRoom } from './components/MeetingRoom';
import { MeetingsView } from './components/MeetingsView';
import { OverviewView } from './components/OverviewView';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { WhiteboardsView } from './components/WhiteboardsView';
import {
  apiFetch,
  clearClientSession,
  connectSocket,
  disconnectSocket,
  setCsrfToken,
} from './lib/api';
import { auth, firebaseLogOut } from './lib/firebase';
import type {
  AppSection,
  MeetingRecord,
  NotificationRecord,
  UserProfile,
  WorkspaceSummary,
} from './types/meetup';

interface ToastItem {
  id: number;
  message: string;
  tone: 'success' | 'error' | 'info';
}

const SECTION_LABELS: Record<AppSection, string> = {
  overview: 'Overview',
  meetings: 'Meetings',
  notes: 'AI Meeting Notes',
  whiteboards: 'Whiteboards',
  files: 'Shared Files',
  contacts: 'Contacts',
  notifications: 'Notifications',
  settings: 'Settings',
  admin: 'Admin Console',
};

export default function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [section, setSection] = useState<AppSection>('overview');
  const [activeRoomCode, setActiveRoomCode] = useState<string | null>(null);
  const [activeNoteMeetingId, setActiveNoteMeetingId] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [showSchedule, setShowSchedule] = useState(false);
  const [meetingsRefreshKey, setMeetingsRefreshKey] = useState(0);

  // Schedule form state
  const [schedTitle, setSchedTitle] = useState('');
  const [schedDesc, setSchedDesc] = useState('');
  const [schedWhen, setSchedWhen] = useState(() => {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    d.setMinutes(0, 0, 0);
    return d.toISOString().slice(0, 16);
  });
  const [schedDuration, setSchedDuration] = useState(45);
  const [schedTranscribe, setSchedTranscribe] = useState(true);
  const [schedBusy, setSchedBusy] = useState(false);

  const notify = useCallback((message: string, tone: 'success' | 'error' | 'info' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  // Restore unified HTTP-only cookie session first; exchange Firebase Google token only if absent
  useEffect(() => {
    let active = true;

    async function restoreSession() {
      try {
        const data = await apiFetch<{ user: UserProfile; csrfToken?: string }>('/api/auth/me');
        if (!active) return;
        setCsrfToken(data.csrfToken);
        setUser(data.user);
        setBooting(false);
        return;
      } catch {
        // No active HTTP-only cookie session; fall through to Firebase identity check
      }

      try {
        await auth.authStateReady();
        if (auth.currentUser) {
          const idToken = await auth.currentUser.getIdToken();
          const data = await apiFetch<{ user: UserProfile; csrfToken?: string }>(
            '/api/auth/google-session',
            {
              method: 'POST',
              headers: { Authorization: `Bearer ${idToken}` },
            },
          );
          if (!active) return;
          setCsrfToken(data.csrfToken);
          setUser(data.user);
        } else if (active) {
          setUser(null);
        }
      } catch {
        if (active) setUser(null);
      } finally {
        if (active) setBooting(false);
      }
    }

    void restoreSession();

    const unsub = onAuthStateChanged(auth, (fbUser) => {
      if (!fbUser) return;
      // Session restoration above handles cold loads cleanly
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  // Load notifications & attach real-time Socket.IO listener
  useEffect(() => {
    if (!user) {
      setNotifications([]);
      return;
    }

    let active = true;
    let cleanup: (() => void) | undefined;

    apiFetch<{ notifications: NotificationRecord[] }>('/api/notifications')
      .then((res) => {
        if (active) setNotifications(res.notifications);
      })
      .catch(() => {});

    apiFetch<{ workspaces: WorkspaceSummary[] }>('/api/workspaces')
      .then((res) => {
        if (!active) return;
        setWorkspaces(res.workspaces);
        setActiveWorkspaceId((prev) =>
          prev && res.workspaces.some((w) => w.id === prev) ? prev : (res.workspaces[0]?.id ?? null),
        );
      })
      .catch(() => {});

    connectSocket().then((sock) => {
      if (!sock || !active) return;
      const onNotif = (notif: NotificationRecord) => {
        setNotifications((prev) => (prev.some((n) => n.id === notif.id) ? prev : [notif, ...prev]));
        notify(notif.title, 'info');
      };
      sock.on('notification:new', onNotif);
      cleanup = () => {
        sock.off('notification:new', onNotif);
      };
    });

    return () => {
      active = false;
      cleanup?.();
    };
  }, [user?.id, notify]);

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Proceed with local teardown
    }
    clearClientSession();
    disconnectSocket();
    await firebaseLogOut().catch(() => {});
    setUser(null);
    setActiveRoomCode(null);
    setSection('overview');
  }

  async function handleStartInstantMeeting() {
    try {
      const res = await apiFetch<{ meeting: MeetingRecord }>('/api/meetings', {
        method: 'POST',
        body: JSON.stringify({
          title: `${user?.name.split(/\s+/)[0] || 'Meetup'}’s Instant Meeting`,
          workspaceId: activeWorkspaceId || undefined,
          instant: true,
          durationMinutes: 45,
          transcriptionEnabled: false,
        }),
      });
      setMeetingsRefreshKey((k) => k + 1);
      setActiveRoomCode(res.meeting.code);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to start meeting.', 'error');
    }
  }

  async function handleJoinCode(code: string) {
    try {
      const res = await apiFetch<{ meeting: MeetingRecord }>(
        `/api/meetings/${encodeURIComponent(code.trim())}/join`,
        { method: 'POST' },
      );
      setActiveRoomCode(res.meeting.code);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Meeting code not found.', 'error');
    }
  }

  async function handleCreateScheduled(e: FormEvent) {
    e.preventDefault();
    if (!schedTitle.trim()) return;
    setSchedBusy(true);
    try {
      await apiFetch<{ meeting: MeetingRecord }>('/api/meetings', {
        method: 'POST',
        body: JSON.stringify({
          title: schedTitle.trim(),
          workspaceId: activeWorkspaceId || undefined,
          description: schedDesc.trim(),
          scheduledAt: schedWhen ? new Date(schedWhen).toISOString() : new Date().toISOString(),
          durationMinutes: Number(schedDuration) || 45,
          transcriptionEnabled: schedTranscribe,
          instant: false,
        }),
      });
      setShowSchedule(false);
      setSchedTitle('');
      setSchedDesc('');
      setMeetingsRefreshKey((k) => k + 1);
      notify('Meeting scheduled and saved.', 'success');
      setSection('meetings');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to schedule meeting.', 'error');
    } finally {
      setSchedBusy(false);
    }
  }

  function handleOpenNote(meetingId: string) {
    setActiveRoomCode(null);
    setActiveNoteMeetingId(meetingId);
    setSection('notes');
  }

  function handleOpenNotificationLink(linkPath: string | null) {
    if (!linkPath) return;
    if (linkPath.startsWith('/notes/')) {
      handleOpenNote(linkPath.replace('/notes/', ''));
    } else if (linkPath.startsWith('/meeting/')) {
      setActiveRoomCode(linkPath.replace('/meeting/', ''));
    } else if (linkPath === '/files') {
      setSection('files');
    }
  }

  async function handleMarkRead(id: string) {
    try {
      await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    } catch {
      // Ignore transient failure
    }
  }

  async function handleMarkAllRead() {
    try {
      await apiFetch('/api/notifications/read-all', { method: 'POST' });
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
      notify('All notifications marked read.', 'info');
    } catch {
      // Ignore transient failure
    }
  }

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)]">
      {booting ? (
        <div className="min-h-screen flex items-center justify-center">
          <MeetupLogo size={36} />
        </div>
      ) : !user ? (
        <AuthView onAuthenticated={setUser} notify={notify} />
      ) : activeRoomCode ? (
        <MeetingRoom
          code={activeRoomCode}
          user={user}
          onExit={() => {
            setActiveRoomCode(null);
            setMeetingsRefreshKey((k) => k + 1);
          }}
          onOpenAiNotes={handleOpenNote}
          notify={notify}
        />
      ) : (
        <div className="flex min-h-screen">
          <Sidebar
            active={section}
            onSelect={(next) => {
              if (next !== 'notes') setActiveNoteMeetingId(null);
              setSection(next);
            }}
            user={user}
            workspaces={workspaces}
            activeWorkspaceId={activeWorkspaceId}
            onSelectWorkspace={(wsId) => {
              setActiveWorkspaceId(wsId);
              setMeetingsRefreshKey((k) => k + 1);
            }}
            unreadCount={unreadCount}
            onLogout={handleLogout}
            mobileOpen={mobileNavOpen}
            onCloseMobile={() => setMobileNavOpen(false)}
          />

          <div className="flex-1 flex flex-col min-w-0">
            {/* Compact Workspace Top Header */}
            <header className="h-16 px-4 sm:px-8 border-b border-[var(--border)] bg-[var(--surface-solid)] sticky top-0 z-30 flex items-center justify-between gap-4 no-print">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(true)}
                  aria-label="Open navigation"
                  className="lg:hidden p-2 rounded-lg border border-[var(--border)] text-[var(--fg-secondary)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] cursor-pointer"
                >
                  <Menu className="h-4 w-4" />
                </button>
                <span className="text-sm text-[var(--fg-muted)] hidden sm:inline">Meetup</span>
                <span className="text-[var(--border-strong)] hidden sm:inline" aria-hidden="true">/</span>
                <span className="text-sm font-semibold text-[var(--fg)] truncate">
                  {SECTION_LABELS[section]}
                </span>
              </div>

              <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                <ThemeToggle variant="pill" />

                <button
                  type="button"
                  onClick={() => setSection('notifications')}
                  aria-label={`Notifications (${unreadCount} unread)`}
                  className="relative p-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[var(--fg-secondary)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] cursor-pointer"
                >
                  <Bell className="h-4 w-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 rounded-full bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-[10px] font-bold flex items-center justify-center tabular-nums">
                      {unreadCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleStartInstantMeeting}
                  aria-label="Start instant meeting"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-btn-bg)] border border-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold px-2.5 sm:px-3.5 py-2 hover:bg-[var(--primary-btn-hover)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Video className="h-3.5 w-3.5 text-[var(--primary-btn-fg)]" />
                  <span className="hidden sm:inline">Instant meeting</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSection('settings')}
                  aria-label="Open profile settings"
                  className="cursor-pointer rounded-full"
                >
                  <UserAvatar name={user.name} src={user.avatarUrl} size="sm" />
                </button>
              </div>
            </header>

            <main className="flex-1 p-5 sm:p-8 max-w-[1320px] w-full mx-auto">
              <AnimatePresence mode="wait">
                <motion.div
                  key={`${section}-${activeNoteMeetingId || ''}`}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16 }}
                >
                  {section === 'overview' && (
                    <OverviewView
                      user={user}
                      onNavigate={setSection}
                      onStartInstant={handleStartInstantMeeting}
                      onOpenSchedule={() => setShowSchedule(true)}
                      onJoinCode={handleJoinCode}
                      onOpenMeeting={setActiveRoomCode}
                      onOpenNote={handleOpenNote}
                      notify={notify}
                    />
                  )}
                  {section === 'meetings' && (
                    <MeetingsView
                      onStartInstant={handleStartInstantMeeting}
                      onOpenSchedule={() => setShowSchedule(true)}
                      onOpenMeeting={setActiveRoomCode}
                      onOpenNote={handleOpenNote}
                      notify={notify}
                      refreshKey={meetingsRefreshKey}
                    />
                  )}
                  {section === 'notes' && (
                    <AiNotesView initialMeetingId={activeNoteMeetingId} notify={notify} />
                  )}
                  {section === 'whiteboards' && <WhiteboardsView user={user} notify={notify} />}
                  {section === 'files' && <FilesView notify={notify} />}
                  {section === 'contacts' && (
                    <ContactsView onStartInstant={handleStartInstantMeeting} notify={notify} />
                  )}
                  {section === 'notifications' && (
                    <NotificationsView
                      notifications={notifications}
                      onMarkRead={handleMarkRead}
                      onMarkAllRead={handleMarkAllRead}
                      onOpenLink={handleOpenNotificationLink}
                    />
                  )}
                  {section === 'settings' && (
                    <SettingsView
                      user={user}
                      workspaces={workspaces}
                      activeWorkspaceId={activeWorkspaceId}
                      onWorkspacesChanged={(list, selectId) => {
                        setWorkspaces(list);
                        if (selectId) setActiveWorkspaceId(selectId);
                        setMeetingsRefreshKey((k) => k + 1);
                      }}
                      onUserUpdated={setUser}
                      notify={notify}
                      onForceSignedOut={() => {
                        clearClientSession();
                        disconnectSocket();
                        void firebaseLogOut().catch(() => {});
                        setUser(null);
                        setActiveRoomCode(null);
                        setSection('overview');
                      }}
                    />
                  )}
                  {section === 'admin' && <AdminView notify={notify} />}
                </motion.div>
              </AnimatePresence>
            </main>
          </div>
        </div>
      )}

      {/* Schedule Meeting Modal */}
      {showSchedule && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4 no-print">
          <form
            onSubmit={handleCreateScheduled}
            className="w-full max-w-lg rounded-xl border border-[var(--border-strong)] bg-[var(--surface-solid)] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-[var(--fg)]">Schedule meeting</h2>
              <button
                type="button"
                onClick={() => setShowSchedule(false)}
                aria-label="Close modal"
                className="p-1 text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label htmlFor="sched-title" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
                Meeting title
              </label>
              <input
                id="sched-title"
                type="text"
                required
                value={schedTitle}
                onChange={(e) => setSchedTitle(e.target.value)}
                placeholder="Quarterly Roadmap Review"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="sched-desc" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
                Agenda (optional)
              </label>
              <textarea
                id="sched-desc"
                rows={2}
                value={schedDesc}
                onChange={(e) => setSchedDesc(e.target.value)}
                placeholder="Key topics to cover..."
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="sched-when" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
                  Date & time
                </label>
                <input
                  id="sched-when"
                  type="datetime-local"
                  value={schedWhen}
                  onChange={(e) => setSchedWhen(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)] focus:border-[var(--border-strong)] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="sched-duration" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
                  Duration (minutes)
                </label>
                <select
                  id="sched-duration"
                  value={schedDuration}
                  onChange={(e) => setSchedDuration(Number(e.target.value))}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)] focus:border-[var(--border-strong)] focus:outline-none"
                >
                  <option value={15}>15 minutes</option>
                  <option value={30}>30 minutes</option>
                  <option value={45}>45 minutes</option>
                  <option value={60}>60 minutes</option>
                  <option value={90}>90 minutes</option>
                </select>
              </div>
            </div>
            <label className="flex items-center gap-2.5 text-xs text-[var(--fg-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={schedTranscribe}
                onChange={(e) => setSchedTranscribe(e.target.checked)}
                className="accent-[#CFFF74]"
              />
              Enable AI transcription prompt (participants confirm consent before capture)
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowSchedule(false)}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-4 py-2 text-xs font-medium text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={schedBusy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-btn-bg)] border border-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] font-semibold px-4 py-2 text-xs hover:bg-[var(--primary-btn-hover)] cursor-pointer disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" />
                {schedBusy ? 'Saving...' : 'Schedule meeting'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Toast Stack */}
      <div
        aria-live="polite"
        className="fixed top-3 left-1/2 -translate-x-1/2 w-[calc(100%-2rem)] max-w-md z-[70] flex flex-col gap-2 pointer-events-none no-print"
      >
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.button
              key={t.id}
              type="button"
              onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              className={`pointer-events-auto text-left rounded-lg border px-4 py-2.5 text-xs font-medium shadow-lg cursor-pointer ${
                t.tone === 'error'
                  ? 'border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-fg)]'
                  : t.tone === 'success'
                    ? 'border-[#2F3A1D] bg-[#2F3A1D] text-[#CFFF74]'
                    : 'border-[var(--border)] bg-[var(--surface-solid)] text-[var(--fg)]'
              }`}
            >
              {t.message}
            </motion.button>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
