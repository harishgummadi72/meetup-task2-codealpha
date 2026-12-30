import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Plus, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { UserProfile, WhiteboardRecord } from '../types/meetup';
import { WhiteboardCanvas } from './WhiteboardCanvas';

export function WhiteboardsView({
  user,
  notify,
}: {
  user: UserProfile;
  notify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [boards, setBoards] = useState<WhiteboardRecord[]>([]);
  const [selected, setSelected] = useState<WhiteboardRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState('');
  const [creating, setCreating] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const res = await apiFetch<{ whiteboards: WhiteboardRecord[] }>('/api/whiteboards');
      setBoards(res.whiteboards);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to load whiteboards.', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setCreating(true);
    try {
      const res = await apiFetch<{ whiteboard: WhiteboardRecord }>('/api/whiteboards', {
        method: 'POST',
        body: JSON.stringify({ title: title.trim() }),
      });
      setBoards((prev) => [res.whiteboard, ...prev]);
      setSelected(res.whiteboard);
      setTitle('');
      notify('Whiteboard created.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create whiteboard.', 'error');
    } finally {
      setCreating(false);
    }
  }

  async function handleDelete(board: WhiteboardRecord) {
    try {
      await apiFetch(`/api/whiteboards/${board.id}`, { method: 'DELETE' });
      setBoards((prev) => prev.filter((b) => b.id !== board.id));
      if (selected?.id === board.id) setSelected(null);
      notify(`Deleted "${board.title}".`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to delete board.', 'error');
    }
  }

  async function handleCompactBoard() {
    if (!selected) return;
    try {
      const res = await apiFetch<{ compacted: boolean; version: number; prunedOps: number; objectCount: number }>(
        `/api/whiteboards/${selected.id}/compact`,
        { method: 'POST' },
      );
      if (res.compacted) {
        setSelected({ ...selected, latestSnapshotVersion: res.version });
        setBoards((prev) =>
          prev.map((b) => (b.id === selected.id ? { ...b, latestSnapshotVersion: res.version } : b)),
        );
        notify(`Snapshot v${res.version} saved (${res.prunedOps} operations compacted).`, 'success');
      } else {
        notify('Board history is already compact.', 'info');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to compact whiteboard.', 'error');
    }
  }

  if (selected) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-medium text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All boards
            </button>
            <div>
              <h1 className="text-xl font-bold text-[var(--fg)]">{selected.title}</h1>
              <p className="text-xs text-[var(--fg-muted)]">
                Synced live over Socket.IO · Snapshot v{selected.latestSnapshotVersion ?? 0}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCompactBoard}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] px-3 py-2 text-xs font-medium text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
          >
            Compact history
          </button>
        </div>
        <WhiteboardCanvas boardId={selected.id} userName={user.name} notify={notify} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--fg)]">Whiteboards</h1>
          <p className="text-sm text-[var(--fg-secondary)] mt-1">
            Co-design diagrams, flows, and meeting retros with synchronized strokes and live cursors.
          </p>
        </div>

        <form onSubmit={handleCreate} className="flex items-center gap-2">
          <label htmlFor="new-board-title" className="sr-only">
            New whiteboard title
          </label>
          <input
            id="new-board-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Board title..."
            className="w-52 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={creating || !title.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-sm font-semibold px-4 py-2.5 hover:bg-[var(--primary-btn-hover)] cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            New board
          </button>
        </form>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 animate-pulse">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-44 rounded-xl bg-[var(--surface)] border border-[var(--border)]" />
          ))}
        </div>
      ) : boards.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-12 text-center">
          <p className="text-sm text-[var(--fg-secondary)]">No whiteboards yet. Create one above to begin collaborating.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {boards.map((b) => (
            <div
              key={b.id}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] p-5 flex flex-col justify-between transition-colors"
            >
              <div>
                <h2 className="text-base font-semibold text-[var(--fg)]">{b.title}</h2>
                <p className="text-xs text-[var(--fg-secondary)] mt-1.5 leading-relaxed">
                  {b.description || 'Collaborative vector canvas with sticky notes and real-time sync.'}
                </p>
              </div>
              <div className="mt-6 pt-4 border-t border-[var(--border)] flex items-center justify-between">
                <span className="text-xs text-[var(--fg-muted)] tabular-nums">
                  Updated {new Date(b.updatedAt).toLocaleDateString()}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleDelete(b)}
                    aria-label={`Delete ${b.title}`}
                    className="p-1.5 rounded-lg text-[var(--fg-muted)] hover:text-[var(--danger-fg)] hover:bg-[var(--danger-bg)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelected(b)}
                    className="rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold px-3 py-1.5 hover:bg-[var(--primary-btn-hover)] cursor-pointer"
                  >
                    Open
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
