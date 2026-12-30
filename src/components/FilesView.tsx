import { useEffect, useRef, useState } from 'react';
import { Download, Eye, FileText, Search, Trash2, Upload, X } from 'lucide-react';
import { apiFetch, uploadFileWithProgress } from '../lib/api';
import type { SharedFileRecord } from '../types/meetup';
import { formatFileSize, validateUploadMeta } from '../utils/meetupLogic';

export function FilesView({
  notify,
}: {
  notify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [files, setFiles] = useState<SharedFileRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [visibility, setVisibility] = useState<'team' | 'meeting' | 'private'>('team');
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [preview, setPreview] = useState<{
    kind: 'text' | 'image' | 'binary';
    text?: string;
    dataUrl?: string;
    file: SharedFileRecord;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function load() {
    setLoading(true);
    try {
      const res = await apiFetch<{ files: SharedFileRecord[] }>('/api/files');
      setFiles(res.files);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to load shared files.', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const validation = validateUploadMeta(file.name, file.size);
    if (!validation.ok) {
      notify(validation.error || 'File rejected.', 'error');
      e.target.value = '';
      return;
    }

    setUploadPct(0);
    try {
      await uploadFileWithProgress(file, visibility, null, (pct) => setUploadPct(pct));
      notify(`Uploaded "${file.name}".`, 'success');
      await load();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Upload failed.', 'error');
    } finally {
      setUploadPct(null);
      e.target.value = '';
    }
  }

  async function handlePreview(file: SharedFileRecord) {
    try {
      const res = await apiFetch<{
        kind: 'text' | 'image' | 'binary';
        text?: string;
        dataUrl?: string;
        file: SharedFileRecord;
      }>(`/api/files/${file.id}/preview`);
      setPreview(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to preview file.', 'error');
    }
  }

  async function handleDownload(file: SharedFileRecord) {
    try {
      const res = await fetch(`/api/files/${file.id}/download`, {
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Download denied or file missing.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.originalName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Download failed.', 'error');
    }
  }

  async function handleVisibilityChange(file: SharedFileRecord, nextVis: string) {
    try {
      await apiFetch(`/api/files/${file.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ visibility: nextVis }),
      });
      setFiles((prev) => prev.map((f) => (f.id === file.id ? { ...f, visibility: nextVis } : f)));
      notify('Sharing permissions updated.', 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update permissions.', 'error');
    }
  }

  async function handleDelete(file: SharedFileRecord) {
    try {
      await apiFetch(`/api/files/${file.id}`, { method: 'DELETE' });
      setFiles((prev) => prev.filter((f) => f.id !== file.id));
      if (preview?.file.id === file.id) setPreview(null);
      notify(`Deleted "${file.originalName}".`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to delete file.', 'error');
    }
  }

  const filtered = files.filter((f) =>
    query.trim() ? f.originalName.toLowerCase().includes(query.trim().toLowerCase()) : true,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--fg)]">Shared files</h1>
          <p className="text-sm text-[var(--fg-secondary)] mt-1">
            Private authenticated storage with extension checks, 20 MB cap, and sharing controls.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Default upload visibility"
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as 'team' | 'meeting' | 'private')}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--fg)]"
          >
            <option value="team">Team visible</option>
            <option value="meeting">Meeting only</option>
            <option value="private">Private</option>
          </select>

          <input
            ref={fileInputRef}
            type="file"
            onChange={handleFileSelect}
            className="sr-only"
            aria-label="Choose file to upload"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadPct !== null}
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-sm font-semibold px-4 py-2.5 hover:bg-[var(--primary-btn-hover)] cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <Upload className="h-4 w-4" />
            {uploadPct !== null ? `Uploading ${uploadPct}%` : 'Upload file'}
          </button>
        </div>
      </div>

      {uploadPct !== null && (
        <div className="h-2 rounded-full bg-[var(--surface)] overflow-hidden border border-[var(--border)]">
          <div className="h-full bg-[var(--surface)] transition-all" style={{ width: `${uploadPct}%` }} />
        </div>
      )}

      <div className="relative max-w-sm">
        <Search className="h-4 w-4 text-[var(--fg-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <label htmlFor="files-search" className="sr-only">
          Search files
        </label>
        <input
          id="files-search"
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search filenames..."
          className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] pl-9 pr-3 py-2 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
        />
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3 animate-pulse">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-12 rounded-lg bg-[var(--surface-muted)]" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center text-sm text-[var(--fg-secondary)]">
            No files found. Upload a document, image, or meeting brief to share.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--border)] text-xs font-medium text-[var(--fg-muted)]">
                  <th className="py-3 px-5">File</th>
                  <th className="py-3 px-4">Size</th>
                  <th className="py-3 px-4">Visibility</th>
                  <th className="py-3 px-4">Uploaded</th>
                  <th className="py-3 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)] text-sm">
                {filtered.map((f) => (
                  <tr key={f.id} className="hover:bg-[var(--surface-muted)]">
                    <td className="py-3.5 px-5">
                      <div className="flex items-center gap-3 min-w-[200px]">
                        <FileText className="h-4 w-4 text-[var(--fg)] shrink-0" />
                        <div className="min-w-0">
                          <p className="font-medium text-[var(--fg)] truncate">{f.originalName}</p>
                          <p className="text-xs text-[var(--fg-muted)] truncate">{f.ownerName || 'Workspace member'}</p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[var(--fg-secondary)] tabular-nums whitespace-nowrap">
                      {formatFileSize(f.sizeBytes)}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <select
                        aria-label={`Visibility for ${f.originalName}`}
                        value={f.visibility}
                        onChange={(e) => handleVisibilityChange(f, e.target.value)}
                        className="rounded-md border border-[var(--border)] bg-[var(--bg)] text-xs text-[var(--fg)] px-2 py-1"
                      >
                        <option value="team">Team</option>
                        <option value="meeting">Meeting</option>
                        <option value="private">Private</option>
                      </select>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[var(--fg-muted)] tabular-nums whitespace-nowrap">
                      {new Date(f.createdAt).toLocaleDateString()}
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handlePreview(f)}
                          aria-label={`Preview ${f.originalName}`}
                          className="p-2 rounded-lg text-[var(--fg-secondary)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] cursor-pointer"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownload(f)}
                          aria-label={`Download ${f.originalName}`}
                          className="p-2 rounded-lg text-[var(--fg-secondary)] hover:text-[var(--fg)] hover:bg-[var(--surface-muted)] cursor-pointer"
                        >
                          <Download className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(f)}
                          aria-label={`Delete ${f.originalName}`}
                          className="p-2 rounded-lg text-[var(--fg-muted)] hover:text-[var(--danger-fg)] hover:bg-[var(--danger-bg)] cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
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

      {/* Preview Modal */}
      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4">
          <div className="w-full max-w-2xl rounded-xl border border-[var(--border-strong)] bg-[var(--surface-solid)] overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-[var(--fg)] truncate">
                  {preview.file.originalName}
                </h2>
                <p className="text-xs text-[var(--fg-muted)] tabular-nums">
                  {formatFileSize(preview.file.sizeBytes)} · {preview.file.mimeType}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreview(null)}
                aria-label="Close preview"
                className="p-1.5 rounded-lg text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 max-h-[65vh] overflow-auto bg-[var(--bg)]">
              {preview.kind === 'text' ? (
                <pre className="text-xs font-mono text-[var(--fg)] whitespace-pre-wrap leading-relaxed">
                  {preview.text}
                </pre>
              ) : preview.kind === 'image' && preview.dataUrl ? (
                <img
                  src={preview.dataUrl}
                  alt={preview.file.originalName}
                  className="max-h-[55vh] mx-auto rounded-lg"
                />
              ) : (
                <div className="py-10 text-center">
                  <p className="text-sm text-[var(--fg-secondary)]">
                    Inline preview is unavailable for this format. Use download to view locally.
                  </p>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 px-5 py-3 border-t border-[var(--border)]">
              <button
                type="button"
                onClick={() => handleDownload(preview.file)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold px-3.5 py-2 hover:bg-[var(--primary-btn-hover)] cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                Download
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
