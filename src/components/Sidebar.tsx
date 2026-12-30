import {
  Bell,
  FileText,
  FolderOpen,
  LayoutDashboard,
  LogOut,
  PenTool,
  Settings,
  Shield,
  Sparkles,
  Users,
  Video,
  X,
} from 'lucide-react';
import type { AppSection, UserProfile, WorkspaceSummary } from '../types/meetup';
import { MeetupLogo, UserAvatar } from './BrandMark';

interface SidebarProps {
  active: AppSection;
  onSelect: (section: AppSection) => void;
  user: UserProfile;
  workspaces: WorkspaceSummary[];
  activeWorkspaceId: string | null;
  onSelectWorkspace: (workspaceId: string) => void;
  unreadCount: number;
  onLogout: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{ id: AppSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'meetings', label: 'Meetings', icon: Video },
  { id: 'notes', label: 'AI Meeting Notes', icon: Sparkles },
  { id: 'whiteboards', label: 'Whiteboards', icon: PenTool },
  { id: 'files', label: 'Shared Files', icon: FolderOpen },
  { id: 'contacts', label: 'Contacts', icon: Users },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function Sidebar({
  active,
  onSelect,
  user,
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  unreadCount,
  onLogout,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const items =
    user.role === 'admin'
      ? [...NAV_ITEMS, { id: 'admin' as AppSection, label: 'Admin Console', icon: Shield }]
      : NAV_ITEMS;

  const content = (
    <div className="flex h-full flex-col bg-[var(--surface-solid)] border-r border-[var(--border)] w-[256px]">
      <div className="flex items-center justify-between px-5 h-16 border-b border-[var(--border)]">
        <button
          type="button"
          onClick={() => {
            onSelect('overview');
            onCloseMobile();
          }}
          className="cursor-pointer"
          aria-label="Go to Meetup overview"
        >
          <MeetupLogo size={26} />
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden p-1.5 rounded-lg text-[var(--fg-secondary)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] cursor-pointer"
          aria-label="Close navigation"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {workspaces.length > 0 && (
        <div className="px-3 pt-3 pb-1 border-b border-[var(--border)]">
          <label htmlFor="workspace-switcher" className="block px-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--fg-muted)]">
            Workspace
          </label>
          <select
            id="workspace-switcher"
            value={activeWorkspaceId || workspaces[0]?.id || ''}
            onChange={(e) => onSelectWorkspace(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--fg)] mb-2 focus:border-[var(--border-strong)] focus:outline-none cursor-pointer"
          >
            {workspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name} ({ws.role})
              </option>
            ))}
          </select>
        </div>
      )}

      <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelect(item.id);
                onCloseMobile();
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center justify-between gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isActive
                  ? 'bg-[var(--nav-active-bg)] text-[var(--nav-active-fg)] font-semibold border border-transparent'
                  : 'text-[var(--fg-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--fg)] border border-transparent'
              }`}
            >
              <span className="inline-flex items-center gap-2.5 truncate">
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </span>
              {item.id === 'notifications' && unreadCount > 0 && (
                <span
                  className={`text-xs font-mono tabular-nums px-1.5 py-0.5 rounded-full ${
                    isActive
                      ? 'bg-[var(--primary-btn-fg)] text-[var(--primary-btn-bg)] font-bold'
                      : 'bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] font-semibold'
                  }`}
                >
                  {unreadCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="border-t border-[var(--border)] p-4 bg-[var(--bg)]">
        <div className="flex items-center gap-3 mb-3">
          <UserAvatar name={user.name} src={user.avatarUrl} size="md" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-[var(--fg)] truncate">{user.name}</p>
            <p className="text-xs text-[var(--fg-muted)] truncate">
              {user.role === 'admin' ? 'Administrator' : user.title}
            </p>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
          <button
            type="button"
            onClick={() => {
              onSelect('notes');
              onCloseMobile();
            }}
            className="text-xs font-medium text-[var(--fg-secondary)] hover:text-[var(--fg)] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <FileText className="h-3.5 w-3.5" />
            Reports
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="text-xs font-medium text-[var(--fg-secondary)] hover:text-[var(--fg)] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0 h-screen sticky top-0 no-print">{content}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex no-print">
          <div
            className="fixed inset-0 bg-[var(--scrim)]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{content}</div>
        </div>
      )}
    </>
  );
}
