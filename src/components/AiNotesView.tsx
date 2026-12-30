import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Download,
  FileAudio,
  History,
  ListChecks,
  Plus,
  Printer,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { apiFetch, getCsrfToken } from '../lib/api';
import type {
  ActionItemRecord,
  AiJobRecord,
  AiNoteRecord,
  AiNoteVersionRecord,
  ConsentEventRecord,
  ConsentGateStatus,
  MeetingParticipant,
  MeetingRecord,
  TranscriptSegment,
  TranscriptSpeaker,
} from '../types/meetup';
import { buildMeetingReportMarkdown, formatTimestampMs } from '../utils/meetupLogic';

interface WorkspacePayload {
  meeting: MeetingRecord;
  transcript: { id: string; status: string; retentionDays?: number; purgeAfter?: string | null; chunkCount?: number };
  speakers: TranscriptSpeaker[];
  segments: TranscriptSegment[];
  note: AiNoteRecord | null;
  noteVersions?: AiNoteVersionRecord[];
  actionItems: ActionItemRecord[];
  shares: Array<{ id: string; sharedWithEmail: string; sharedAt: string }>;
  participants: MeetingParticipant[];
  consentEvents?: ConsentEventRecord[];
  consentStatus?: ConsentGateStatus;
  jobs?: AiJobRecord[];
}

type NotesTab =
  | 'summary'
  | 'transcript'
  | 'decisions'
  | 'actions'
  | 'review'
  | 'versions'
  | 'jobs'
  | 'consent';

export function AiNotesView({
  initialMeetingId,
  notify,
}: {
  initialMeetingId?: string | null;
  notify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [notes, setNotes] = useState<AiNoteRecord[]>([]);
  const [meetings, setMeetings] = useState<MeetingRecord[]>([]);
  const [activeMeetingId, setActiveMeetingId] = useState<string | null>(initialMeetingId ?? null);
  const [workspace, setWorkspace] = useState<WorkspacePayload | null>(null);
  const [activeTab, setActiveTab] = useState<NotesTab>('summary');
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [transcriptInput, setTranscriptInput] = useState('');
  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState('');
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [segDraftText, setSegDraftText] = useState('');
  const [shareEmails, setShareEmails] = useState('');
  const [showShareModal, setShowShareModal] = useState(false);
  const [newActionTitle, setNewActionTitle] = useState('');
  const [newActionOwner, setNewActionOwner] = useState('');
  const [newActionDue, setNewActionDue] = useState('');
  const [retentionDraft, setRetentionDraft] = useState(90);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const audioRef = useRef<HTMLInputElement | null>(null);

  async function loadLibrary() {
    setLoading(true);
    try {
      const [nRes, mRes] = await Promise.all([
        apiFetch<{ notes: AiNoteRecord[] }>('/api/notes'),
        apiFetch<{ meetings: MeetingRecord[] }>('/api/meetings'),
      ]);
      setNotes(nRes.notes);
      setMeetings(mRes.meetings);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load AI notes.', 'error');
    } finally {
      setLoading(false);
    }
  }

  async function loadWorkspace(meetingId: string) {
    setLoading(true);
    try {
      const data = await apiFetch<WorkspacePayload>(`/api/meetings/${meetingId}/ai-workspace`);
      setWorkspace(data);
      setSummaryDraft(data.note?.executiveSummary || '');
      setRetentionDraft(data.meeting.retentionDays || data.transcript.retentionDays || 90);
      if (!data.note) setActiveTab('transcript');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load workspace.', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (activeMeetingId) {
      void loadWorkspace(activeMeetingId);
    } else {
      void loadLibrary();
    }
  }, [activeMeetingId]);

  useEffect(() => {
    if (initialMeetingId) {
      setActiveMeetingId(initialMeetingId);
    }
  }, [initialMeetingId]);

  async function handleAddTranscript(e: FormEvent) {
    e.preventDefault();
    if (!activeMeetingId || !transcriptInput.trim()) return;
    try {
      await apiFetch(`/api/meetings/${activeMeetingId}/transcript/segments`, {
        method: 'POST',
        body: JSON.stringify({ rawText: transcriptInput.trim() }),
      });
      setTranscriptInput('');
      notify('Transcript segments saved.', 'success');
      await loadWorkspace(activeMeetingId);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save transcript.', 'error');
    }
  }

  async function handleSaveSegmentEdit(segId: string) {
    if (!activeMeetingId || !segDraftText.trim()) return;
    try {
      await apiFetch(`/api/meetings/${activeMeetingId}/transcript/segments/${segId}`, {
        method: 'PATCH',
        body: JSON.stringify({ text: segDraftText.trim() }),
      });
      setEditingSegId(null);
      setSegDraftText('');
      notify('Transcript line updated.', 'success');
      await loadWorkspace(activeMeetingId);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update transcript line.', 'error');
    }
  }

  async function handleAudioUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !activeMeetingId) return;
    setTranscribing(true);
    try {
      const csrf = getCsrfToken();
      const formData = new FormData();
      formData.append('audio', file);
      const res = await fetch(`/api/meetings/${activeMeetingId}/transcribe-audio`, {
        method: 'POST',
        credentials: 'include',
        headers: csrf ? { 'X-CSRF-Token': csrf } : {},
        body: formData,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Audio transcription failed.');
      if (json.silent) {
        notify('No speech detected in the uploaded audio clip.', 'info');
      } else {
        notify(`Transcribed ${json.segments?.length || 0} timestamped segment(s).`, 'success');
      }
      setActiveTab('transcript');
      await loadWorkspace(activeMeetingId);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Audio transcription failed.', 'error');
    } finally {
      setTranscribing(false);
      e.target.value = '';
    }
  }

  async function handleRenameSpeaker(
    speaker: TranscriptSpeaker,
    nextName: string,
    confidence: 'verified' | 'inferred' | 'unassigned' = 'verified',
  ) {
    if (!activeMeetingId || !nextName.trim()) return;
    try {
      await apiFetch(`/api/meetings/${activeMeetingId}/transcript/speakers/${speaker.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ displayName: nextName.trim(), confidence }),
      });
      notify('Speaker attribution verified across transcript.', 'success');
      await loadWorkspace(activeMeetingId);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update speaker.', 'error');
    }
  }

  async function handleGenerateNotes() {
    if (!activeMeetingId) return;
    setGenerating(true);
    try {
      const res = await apiFetch<{
        modelUsed?: string;
        chunkCount?: number;
        hostDelivery?: { hostEmail: string | null; emailSent: boolean; emailStatus: string };
      }>(
        `/api/meetings/${activeMeetingId}/generate-notes`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      const delivery = res.hostDelivery;
      const deliveryNote = delivery?.hostEmail
        ? delivery.emailSent
          ? ` Sent to meeting host (${delivery.hostEmail}).`
          : ` Delivered to meeting host (${delivery.hostEmail}) in-app.`
        : '';
      notify(
        `AI report generated${res.chunkCount && res.chunkCount > 1 ? ` across ${res.chunkCount} chunks` : ''}.${deliveryNote}`,
        'success',
      );
      setActiveTab('summary');
      await loadWorkspace(activeMeetingId);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to generate AI notes.', 'error');
    } finally {
      setGenerating(false);
    }
  }

  async function handleRetryJob(jobId: string) {
    if (!activeMeetingId) return;
    setRetryingJobId(jobId);
    try {
      await apiFetch(`/api/meetings/${activeMeetingId}/ai-jobs/${jobId}/retry`, { method: 'POST' });
      notify('AI job retried and completed.', 'success');
      await loadWorkspace(activeMeetingId);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Retry failed.', 'error');
    } finally {
      setRetryingJobId(null);
    }
  }

  async function handleUpdatePolicy(patch: {
    transcriptionEnabled?: boolean;
    consentPolicy?: 'host_or_all' | 'all_active';
    retentionDays?: number;
  }) {
    if (!activeMeetingId) return;
    setSavingPolicy(true);
    try {
      await apiFetch(`/api/meetings/${activeMeetingId}/transcription-policy`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      notify('Transcription & retention policy updated.', 'success');
      await loadWorkspace(activeMeetingId);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update policy.', 'error');
    } finally {
      setSavingPolicy(false);
    }
  }

  async function handleSaveSummary() {
    if (!workspace?.note) return;
    try {
      const res = await apiFetch<{ note: AiNoteRecord }>(`/api/notes/${workspace.note.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ executiveSummary: summaryDraft }),
      });
      setWorkspace({ ...workspace, note: res.note });
      setEditingSummary(false);
      notify(`Summary saved (v${res.note.currentVersion ?? 1}).`, 'success');
      await loadWorkspace(workspace.meeting.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save summary.', 'error');
    }
  }

  async function handleApprove() {
    if (!workspace?.note) return;
    try {
      const res = await apiFetch<{ note: AiNoteRecord }>(`/api/notes/${workspace.note.id}/approve`, {
        method: 'POST',
      });
      setWorkspace({ ...workspace, note: res.note });
      notify('Meeting report approved and unlocked for sharing.', 'success');
      await loadWorkspace(workspace.meeting.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Approval failed.', 'error');
    }
  }

  async function handleShare(e: FormEvent) {
    e.preventDefault();
    if (!workspace?.note) return;
    const emails = shareEmails
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (emails.length === 0) return;
    try {
      const res = await apiFetch<{ smtpConfigured?: boolean; emailsSent?: number; emailsFailed?: number }>(
        `/api/notes/${workspace.note.id}/share`,
        {
          method: 'POST',
          body: JSON.stringify({ emails }),
        },
      );
      setShowShareModal(false);
      setShareEmails('');
      const emailInfo = res.smtpConfigured
        ? ` (${res.emailsSent || 0} email(s) sent)`
        : ' (shared in-app; configure SMTP for outbound email)';
      notify(`Shared approved notes with ${emails.length} recipient(s)${emailInfo}.`, 'success');
      await loadWorkspace(workspace.meeting.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to share notes.', 'error');
    }
  }

  async function handleAddActionItem(e: FormEvent) {
    e.preventDefault();
    if (!workspace?.note || !newActionTitle.trim()) return;
    try {
      const res = await apiFetch<{ actionItem: ActionItemRecord }>(
        `/api/notes/${workspace.note.id}/action-items`,
        {
          method: 'POST',
          body: JSON.stringify({
            title: newActionTitle.trim(),
            assigneeName: newActionOwner.trim() || 'Unassigned',
            dueDate: newActionDue.trim() || null,
            uncertainDeadline: !newActionDue.trim(),
            priority: 'medium',
          }),
        },
      );
      setWorkspace({ ...workspace, actionItems: [...workspace.actionItems, res.actionItem] });
      setNewActionTitle('');
      setNewActionOwner('');
      setNewActionDue('');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to add action item.', 'error');
    }
  }

  async function handleToggleAction(item: ActionItemRecord) {
    if (!workspace) return;
    const next = item.status === 'done' ? 'open' : 'done';
    try {
      await apiFetch(`/api/action-items/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      setWorkspace({
        ...workspace,
        actionItems: workspace.actionItems.map((a) => (a.id === item.id ? { ...a, status: next } : a)),
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update task.', 'error');
    }
  }

  async function handleDeleteAction(id: string) {
    if (!workspace) return;
    try {
      await apiFetch(`/api/action-items/${id}`, { method: 'DELETE' });
      setWorkspace({
        ...workspace,
        actionItems: workspace.actionItems.filter((a) => a.id !== id),
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to remove task.', 'error');
    }
  }

  function handleDownloadMarkdown() {
    if (!workspace?.note) return;
    const md = buildMeetingReportMarkdown({
      title: workspace.meeting.title,
      date: new Date(workspace.meeting.scheduledAt || workspace.meeting.createdAt).toLocaleDateString(),
      durationMinutes: workspace.meeting.durationMinutes,
      participants: workspace.participants.map((p) => p.displayName),
      executiveSummary: workspace.note.executiveSummary,
      discussionPoints: workspace.note.discussionPoints,
      decisions: workspace.note.decisions,
      actionItems: workspace.actionItems,
      pendingQuestions: workspace.note.pendingQuestions,
      followUps: workspace.note.followUps,
    });
    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${workspace.meeting.code}-notes.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleDownloadJson() {
    if (!workspace?.note) return;
    const payload = {
      meeting: {
        id: workspace.meeting.id,
        code: workspace.meeting.code,
        title: workspace.meeting.title,
        durationMinutes: workspace.meeting.durationMinutes,
      },
      report: {
        version: workspace.note.currentVersion ?? 1,
        status: workspace.note.status,
        modelUsed: workspace.note.modelUsed,
        executiveSummary: workspace.note.executiveSummary,
        discussionPoints: workspace.note.discussionPoints,
        decisions: workspace.note.decisions,
        actionItems: workspace.actionItems,
        pendingQuestions: workspace.note.pendingQuestions,
        followUps: workspace.note.followUps,
        uncertainFlags: workspace.note.uncertainFlags,
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${workspace.meeting.code}-report.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Library view
  if (!activeMeetingId) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--fg)]">AI Meeting Notes</h1>
          <p className="text-sm text-[var(--fg-secondary)] mt-1">
            Review timestamped transcripts, verify speaker attribution, track versions, and share approved reports.
          </p>
        </div>

        {loading ? (
          <div className="space-y-3 animate-pulse">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-24 rounded-xl bg-[var(--surface)] border border-[var(--border)]" />
            ))}
          </div>
        ) : (
          <div className="space-y-6">
            {notes.length > 0 && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {notes.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => setActiveMeetingId(n.meetingId)}
                    className="text-left rounded-xl border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] p-5 transition-colors cursor-pointer flex flex-col justify-between"
                  >
                    <div>
                      <p className="text-xs text-[var(--fg-muted)] tabular-nums">
                        {n.meetingCode} · v{n.currentVersion ?? 1} ·{' '}
                        {n.status === 'approved'
                          ? 'Approved'
                          : n.status === 'shared'
                            ? 'Shared'
                            : 'Draft'}
                        {' · '}
                        {n.actionItemCount ?? 0} tasks
                      </p>
                      <h2 className="mt-1.5 text-base font-semibold text-[var(--fg)]">
                        {n.meetingTitle || 'Meeting report'}
                      </h2>
                      <p className="mt-2 text-sm text-[var(--fg-secondary)] line-clamp-3 leading-relaxed">
                        {n.executiveSummary}
                      </p>
                    </div>
                    {(n.uncertainFlags?.length || 0) > 0 && (
                      <p className="mt-4 pt-3 border-t border-[var(--border)] text-xs text-[var(--fg)] inline-flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        {n.uncertainFlags.length} item(s) flagged for host review
                      </p>
                    )}
                  </button>
                ))}
              </div>
            )}

            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[var(--border)] text-sm font-semibold text-[var(--fg)]">
                Open notes workspace by meeting
              </div>
              <div className="divide-y divide-[var(--border)]">
                {meetings.length === 0 ? (
                  <p className="px-5 py-8 text-xs text-[var(--fg-muted)] text-center">
                    Create or join a meeting to begin capturing transcripts and AI notes.
                  </p>
                ) : (
                  meetings.map((m) => (
                    <div key={m.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[var(--fg)] truncate">{m.title}</p>
                        <p className="text-xs text-[var(--fg-muted)] tabular-nums">
                          {m.code} · {m.durationMinutes} min
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveMeetingId(m.id)}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] hover:border-[var(--border-strong)] text-xs font-medium text-[var(--fg)] px-3 py-1.5 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        Open workspace
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (loading || !workspace) {
    return (
      <div className="py-12 text-center text-sm text-[var(--fg-secondary)]">Loading AI notes workspace...</div>
    );
  }

  const isApproved =
    workspace.note?.status === 'approved' || workspace.note?.status === 'shared';
  const reviewCount = workspace.note?.uncertainFlags?.length ?? 0;
  const unassignedSpeakers = workspace.speakers.filter((s) => s.confidence === 'unassigned').length;
  const consentAllowed = Boolean(workspace.consentStatus?.allowed);

  const tabs: Array<{ id: NotesTab; label: string; count?: number }> = [
    { id: 'summary', label: 'Summary' },
    { id: 'transcript', label: 'Transcript', count: workspace.segments.length },
    { id: 'decisions', label: 'Decisions', count: workspace.note?.decisions?.length ?? 0 },
    { id: 'actions', label: 'Action items', count: workspace.actionItems.length },
    { id: 'review', label: 'Needs review', count: reviewCount + unassignedSpeakers },
    { id: 'versions', label: 'Versions', count: workspace.noteVersions?.length ?? 0 },
    { id: 'jobs', label: 'Jobs', count: workspace.jobs?.length ?? 0 },
    { id: 'consent', label: 'Consent & retention' },
  ];

  return (
    <div className="space-y-6">
      {/* Header Toolbar */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 pb-5 border-b border-[var(--border)] no-print">
        <div className="flex items-start gap-3">
          <button
            type="button"
            onClick={() => {
              setActiveMeetingId(null);
              setWorkspace(null);
            }}
            aria-label="Back to notes library"
            className="mt-1 p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <p className="text-xs text-[var(--fg-muted)] tabular-nums">
              {workspace.meeting.code} · {workspace.meeting.durationMinutes} min ·{' '}
              {workspace.note
                ? `${workspace.note.status} · v${workspace.note.currentVersion ?? 1}`
                : 'no report yet'}
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-[var(--fg)]">
              {workspace.meeting.title}
            </h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={audioRef}
            type="file"
            accept="audio/*,.mp3,.wav,.webm,.m4a,.ogg"
            onChange={handleAudioUpload}
            className="sr-only"
          />
          <button
            type="button"
            onClick={() => audioRef.current?.click()}
            disabled={transcribing}
            title={consentAllowed ? 'Upload audio file to transcribe' : 'Enable consent before transcribing audio'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs font-medium text-[var(--fg)] hover:border-[var(--border-strong)] cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <FileAudio className="h-3.5 w-3.5 text-[var(--fg)]" />
            {transcribing ? 'Transcribing...' : 'Transcribe audio'}
          </button>

          <button
            type="button"
            onClick={handleGenerateNotes}
            disabled={generating}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] px-3.5 py-2 text-xs font-semibold hover:bg-[var(--primary-btn-hover)] cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {generating ? 'Generating...' : 'Generate AI notes'}
          </button>

          {workspace.note && (
            <>
              <button
                type="button"
                onClick={handleApprove}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-xs font-medium text-[var(--fg)] hover:border-[var(--border-strong)] cursor-pointer whitespace-nowrap shrink-0"
              >
                <CheckCircle2 className="h-3.5 w-3.5 text-[var(--fg)]" />
                {isApproved ? 'Approved' : 'Approve'}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!isApproved) {
                    notify('Approve the meeting report first before sharing.', 'info');
                    return;
                  }
                  setShowShareModal(true);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 ${
                  isApproved
                    ? 'border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] hover:bg-[var(--surface-muted)]'
                    : 'border-[var(--border)] bg-[var(--bg)] text-[var(--fg-muted)]'
                }`}
              >
                <Share2 className="h-3.5 w-3.5" />
                Share
              </button>
              <button
                type="button"
                onClick={handleDownloadMarkdown}
                className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
                aria-label="Export Markdown report"
                title="Export Markdown"
              >
                <Download className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleDownloadJson}
                className="px-2 py-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[10px] font-mono text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
                aria-label="Export JSON report"
                title="Export JSON"
              >
                JSON
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="p-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--fg-secondary)] hover:text-[var(--fg)] cursor-pointer"
                aria-label="Print or save PDF report"
                title="Print / PDF"
              >
                <Printer className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Consent Gate Banner */}
      {!consentAllowed && (
        <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-muted)] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--fg)] no-print">
          <span className="inline-flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--fg)] shrink-0" />
            <span>
              Audio transcription is gated: {workspace.consentStatus?.reason || 'Participant consent is required.'}
            </span>
          </span>
          <button
            type="button"
            onClick={() => setActiveTab('consent')}
            className="text-[var(--fg)] font-medium hover:underline cursor-pointer"
          >
            Manage consent
          </button>
        </div>
      )}

      {/* Workspace Tabs */}
      <nav
        aria-label="AI notes workspace sections"
        className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-[var(--border)] no-print"
      >
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-3 py-2 text-xs font-medium rounded-t-lg border-b-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              activeTab === tab.id
                ? 'border-[#CFFF74] text-[var(--fg)] bg-[var(--surface)]/60'
                : 'border-transparent text-[var(--fg-secondary)] hover:text-[var(--fg)]'
            }`}
          >
            {tab.label}
            {typeof tab.count === 'number' && tab.count > 0 && (
              <span className="ml-1.5 font-mono text-[10px] opacity-80 tabular-nums">{tab.count}</span>
            )}
          </button>
        ))}
      </nav>

      {/* Tab Content */}
      {activeTab === 'summary' && (
        <div className="space-y-5 print-surface">
          {!workspace.note ? (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-12 text-center">
              <Sparkles className="h-8 w-8 text-[var(--fg)] mx-auto mb-3" />
              <h2 className="text-lg font-semibold text-[var(--fg)]">Ready to generate notes</h2>
              <p className="text-sm text-[var(--fg-secondary)] mt-1.5 max-w-md mx-auto">
                Add or transcribe meeting dialogue in the Transcript tab, then click &ldquo;Generate AI notes&rdquo;.
              </p>
            </div>
          ) : (
            <>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-base font-semibold text-[var(--fg)]">Executive summary</h2>
                  <button
                    type="button"
                    onClick={() => {
                      if (editingSummary) {
                        void handleSaveSummary();
                      } else {
                        setEditingSummary(true);
                      }
                    }}
                    className="text-xs text-[var(--fg)] hover:underline cursor-pointer no-print"
                  >
                    {editingSummary ? 'Save summary' : 'Edit'}
                  </button>
                </div>
                {editingSummary ? (
                  <textarea
                    rows={5}
                    value={summaryDraft}
                    onChange={(e) => setSummaryDraft(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 text-sm text-[var(--fg)] focus:border-[var(--border-strong)] focus:outline-none"
                  />
                ) : (
                  <p className="text-sm text-[var(--fg-secondary)] leading-relaxed">
                    {workspace.note.executiveSummary}
                  </p>
                )}
                <p className="mt-4 pt-3 border-t border-[var(--border)] text-[11px] text-[var(--fg-muted)]">
                  Model: {workspace.note.modelUsed} · Version {workspace.note.currentVersion ?? 1} · Updated{' '}
                  {new Date(workspace.note.updatedAt || workspace.note.generatedAt).toLocaleString()}
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
                  <h2 className="text-base font-semibold text-[var(--fg)] mb-3">Key discussion points</h2>
                  <ul className="space-y-2.5 text-sm text-[var(--fg-secondary)] list-disc list-inside leading-relaxed">
                    {workspace.note.discussionPoints.map((pt, idx) => (
                      <li key={idx}>{pt}</li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-5">
                  <div>
                    <h2 className="text-base font-semibold text-[var(--fg)] mb-2">Pending questions</h2>
                    <ul className="space-y-2 text-sm text-[var(--fg-secondary)] list-disc list-inside leading-relaxed">
                      {workspace.note.pendingQuestions.length > 0 ? (
                        workspace.note.pendingQuestions.map((q, idx) => <li key={idx}>{q}</li>)
                      ) : (
                        <li className="list-none text-[var(--fg-muted)]">No open questions logged.</li>
                      )}
                    </ul>
                  </div>
                  <div className="pt-4 border-t border-[var(--border)]">
                    <h2 className="text-base font-semibold text-[var(--fg)] mb-2">Follow-up requirements</h2>
                    <ul className="space-y-2 text-sm text-[var(--fg-secondary)] list-disc list-inside leading-relaxed">
                      {workspace.note.followUps.length > 0 ? (
                        workspace.note.followUps.map((f, idx) => <li key={idx}>{f}</li>)
                      ) : (
                        <li className="list-none text-[var(--fg-muted)]">No follow-ups recorded.</li>
                      )}
                    </ul>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === 'transcript' && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] flex flex-col">
          <div className="px-5 py-4 border-b border-[var(--border)]">
            <h2 className="text-sm font-semibold text-[var(--fg)]">Timestamped transcript & speaker mapping</h2>
            <p className="text-xs text-[var(--fg-muted)] mt-0.5">
              {workspace.segments.length} segments · Diarized labels are never assumed to match real people until verified.
            </p>
          </div>

          {workspace.speakers.length > 0 && (
            <div className="px-5 py-3 border-b border-[var(--border)] space-y-2">
              <p className="text-[11px] font-medium text-[var(--fg-muted)]">Detected speakers</p>
              <div className="flex flex-wrap gap-2">
                {workspace.speakers.map((s) => (
                  <SpeakerEditor
                    key={s.id}
                    speaker={s}
                    participants={workspace.participants}
                    onRename={(name) => handleRenameSpeaker(s, name, 'verified')}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="p-5 space-y-4 max-h-[540px] overflow-y-auto">
            {workspace.segments.length === 0 ? (
              <p className="text-xs text-[var(--fg-muted)] py-8 text-center">
                No transcript recorded yet. Upload meeting audio (requires consent) or paste timestamped dialogue below.
              </p>
            ) : (
              workspace.segments.map((seg) => (
                <div key={seg.id} className="space-y-1 border-b border-[var(--border)]/40 pb-3 last:border-b-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono text-[var(--fg)] tabular-nums shrink-0">
                      {formatTimestampMs(seg.timestampMs)}
                    </span>
                    <span className="font-semibold text-[var(--fg)]">{seg.speakerLabel}</span>
                    {seg.confidence && (
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded border ${
                          seg.confidence === 'verified'
                            ? 'border-[var(--border-strong)] text-[var(--fg)]'
                            : seg.confidence === 'unassigned'
                              ? 'border-[var(--border-strong)] text-[var(--fg)]'
                              : 'border-[var(--border)] text-[var(--fg-muted)]'
                        }`}
                      >
                        {seg.confidence}
                      </span>
                    )}
                    {seg.overlapWarning && (
                      <span className="text-[10px] text-[var(--fg)] inline-flex items-center gap-1">
                        <AlertTriangle className="h-3 w-3" />
                        Overlap
                      </span>
                    )}
                    {seg.isPartial && <span className="text-[10px] text-[var(--fg-muted)]">partial</span>}
                    {seg.edited && <span className="text-[10px] text-[var(--fg-muted)]">(edited)</span>}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingSegId(seg.id);
                        setSegDraftText(seg.text);
                      }}
                      className="ml-auto text-[11px] text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
                    >
                      Edit
                    </button>
                  </div>
                  {editingSegId === seg.id ? (
                    <div className="flex flex-col sm:flex-row gap-2 pt-1">
                      <input
                        type="text"
                        value={segDraftText}
                        onChange={(e) => setSegDraftText(e.target.value)}
                        className="flex-1 rounded-lg border border-[#CFFF74] bg-[var(--bg)] px-3 py-1.5 text-sm text-[var(--fg)]"
                      />
                      <button
                        type="button"
                        onClick={() => handleSaveSegmentEdit(seg.id)}
                        className="rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold px-3 py-1.5 cursor-pointer"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingSegId(null)}
                        className="rounded-lg border border-[var(--border)] text-xs text-[var(--fg-secondary)] px-3 py-1.5 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <p className="text-sm text-[var(--fg-secondary)] leading-relaxed">{seg.text}</p>
                  )}
                </div>
              ))
            )}
          </div>

          <form onSubmit={handleAddTranscript} className="p-4 border-t border-[var(--border)] space-y-2">
            <label htmlFor="add-transcript-text" className="block text-xs font-medium text-[var(--fg-secondary)]">
              Add or paste timestamped dialogue
            </label>
            <textarea
              id="add-transcript-text"
              rows={3}
              value={transcriptInput}
              onChange={(e) => setTranscriptInput(e.target.value)}
              placeholder="[00:15] Speaker 1: We decided to ship on Friday pending QA."
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!transcriptInput.trim()}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] hover:border-[var(--border-strong)] text-xs font-medium text-[var(--fg)] py-2 cursor-pointer disabled:opacity-50"
            >
              Append transcript lines
            </button>
          </form>
        </section>
      )}

      {activeTab === 'decisions' && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
          <h2 className="text-base font-semibold text-[var(--fg)] mb-4">Decisions made</h2>
          {!workspace.note || workspace.note.decisions.length === 0 ? (
            <p className="text-sm text-[var(--fg-muted)]">No decisions recorded yet.</p>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {workspace.note.decisions.map((d, idx) => (
                <li key={idx} className="py-3.5 space-y-1">
                  <p className="text-sm text-[var(--fg)] leading-relaxed">{d.text}</p>
                  <p className="text-xs text-[var(--fg-muted)] inline-flex flex-wrap items-center gap-2">
                    <span>{d.owner ? `Owner: ${d.owner}` : 'Owner unassigned'}</span>
                    {d.uncertain && (
                      <span className="text-[var(--fg)] inline-flex items-center gap-1">
                        <AlertTriangle className="h-3 w-3" />
                        Needs review
                      </span>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {activeTab === 'actions' && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6">
          <div className="flex items-center gap-2 mb-4">
            <ListChecks className="h-4 w-4 text-[var(--fg)]" />
            <h2 className="text-base font-semibold text-[var(--fg)]">Action items</h2>
          </div>
          {!workspace.note ? (
            <p className="text-sm text-[var(--fg-muted)]">Generate AI notes first to extract and manage action items.</p>
          ) : (
            <>
              <div className="divide-y divide-[var(--border)]">
                {workspace.actionItems.length === 0 ? (
                  <p className="py-4 text-xs text-[var(--fg-muted)]">No action items extracted yet.</p>
                ) : (
                  workspace.actionItems.map((item) => (
                    <div key={item.id} className="flex items-start justify-between gap-3 py-3">
                      <button
                        type="button"
                        onClick={() => handleToggleAction(item)}
                        className="flex items-start gap-3 text-left flex-1 cursor-pointer"
                      >
                        <span
                          className={`mt-0.5 h-4 w-4 rounded border flex items-center justify-center shrink-0 ${
                            item.status === 'done'
                              ? 'bg-[var(--surface)] border-[#CFFF74] text-[var(--fg)]'
                              : 'border-[var(--border)]'
                          }`}
                        >
                          {item.status === 'done' && <Check className="h-3 w-3" />}
                        </span>
                        <div>
                          <p
                            className={`text-sm font-medium ${
                              item.status === 'done' ? 'line-through text-[var(--fg-muted)]' : 'text-[var(--fg)]'
                            }`}
                          >
                            {item.title}
                          </p>
                          <p className="text-xs text-[var(--fg-muted)] mt-0.5 tabular-nums">
                            {item.assigneeName} · {item.dueDate || 'Deadline TBD'}
                            {item.uncertainDeadline ? ' (confirm deadline)' : ''} · {item.priority}
                          </p>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteAction(item.id)}
                        aria-label={`Remove task ${item.title}`}
                        className="p-1.5 rounded-lg text-[var(--fg-muted)] hover:text-[var(--danger-fg)] hover:bg-[var(--danger-bg)] cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>

              <form
                onSubmit={handleAddActionItem}
                className="mt-4 pt-4 border-t border-[var(--border)] grid grid-cols-1 sm:grid-cols-12 gap-2"
              >
                <input
                  type="text"
                  value={newActionTitle}
                  onChange={(e) => setNewActionTitle(e.target.value)}
                  placeholder="Add action item..."
                  className="sm:col-span-5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg)] placeholder:text-[var(--fg-muted)]"
                />
                <input
                  type="text"
                  value={newActionOwner}
                  onChange={(e) => setNewActionOwner(e.target.value)}
                  placeholder="Assignee"
                  className="sm:col-span-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg)] placeholder:text-[var(--fg-muted)]"
                />
                <input
                  type="text"
                  value={newActionDue}
                  onChange={(e) => setNewActionDue(e.target.value)}
                  placeholder="Due date"
                  className="sm:col-span-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg)] placeholder:text-[var(--fg-muted)]"
                />
                <button
                  type="submit"
                  disabled={!newActionTitle.trim()}
                  className="sm:col-span-2 inline-flex items-center justify-center gap-1 rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold py-2 cursor-pointer disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </form>
            </>
          )}
        </section>
      )}

      {activeTab === 'review' && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-[var(--fg)] inline-flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-[var(--fg)]" />
              Uncertain items & attribution checks
            </h2>
            <p className="text-xs text-[var(--fg-secondary)] mt-1">
              Verify these flags before approving the final report for distribution.
            </p>
          </div>
          {(workspace.note?.uncertainFlags?.length ?? 0) === 0 && unassignedSpeakers === 0 ? (
            <p className="text-sm text-[var(--fg)]">No flagged ambiguities or unverified speakers remain.</p>
          ) : (
            <ul className="space-y-2.5 text-sm text-[var(--fg)] list-disc list-inside">
              {workspace.note?.uncertainFlags?.map((flag, idx) => <li key={idx}>{flag}</li>)}
              {unassignedSpeakers > 0 && (
                <li>
                  {unassignedSpeakers} speaker label(s) are still unverified — open Transcript tab to map them to real participants.
                </li>
              )}
            </ul>
          )}
        </section>
      )}

      {activeTab === 'versions' && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4">
          <h2 className="text-base font-semibold text-[var(--fg)] inline-flex items-center gap-2">
            <History className="h-4 w-4 text-[var(--fg)]" />
            Report version history
          </h2>
          {!workspace.noteVersions || workspace.noteVersions.length === 0 ? (
            <p className="text-sm text-[var(--fg-muted)]">No saved versions yet.</p>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {workspace.noteVersions.map((ver) => (
                <div key={ver.id} className="py-3.5 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-[var(--fg)] font-semibold">
                      v{ver.versionNumber} · {ver.changeReason}
                    </span>
                    <span className="text-[var(--fg-muted)] tabular-nums">
                      {new Date(ver.createdAt).toLocaleString()} · {ver.modelUsed}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--fg-secondary)] line-clamp-2">
                    {ver.snapshotJson?.executiveSummary || 'Snapshot saved'}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === 'jobs' && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4">
          <h2 className="text-base font-semibold text-[var(--fg)] inline-flex items-center gap-2">
            <Clock className="h-4 w-4 text-[var(--fg)]" />
            AI processing jobs
          </h2>
          {!workspace.jobs || workspace.jobs.length === 0 ? (
            <p className="text-sm text-[var(--fg-muted)]">No background AI jobs have run for this meeting yet.</p>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {workspace.jobs.map((job) => (
                <div key={job.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="text-[var(--fg)] font-medium">
                      {job.jobType} ·{' '}
                      <span
                        className={
                          job.status === 'completed'
                            ? 'text-[var(--fg)]'
                            : job.status === 'failed' || job.status === 'cancelled'
                              ? 'text-[var(--fg)] font-semibold'
                              : 'text-[var(--fg)]'
                        }
                      >
                        {job.status}
                      </span>
                    </p>
                    <p className="text-[var(--fg-muted)] mt-0.5 tabular-nums">
                      Attempts {job.attempts}/{job.maxAttempts} · {new Date(job.createdAt).toLocaleString()}
                      {job.errorMessage ? ` · ${job.errorMessage}` : ''}
                    </p>
                  </div>
                  {job.status === 'failed' && job.jobType === 'generate_notes' && (
                    <button
                      type="button"
                      disabled={retryingJobId === job.id}
                      onClick={() => handleRetryJob(job.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] hover:border-[var(--border-strong)] px-3 py-1.5 text-xs text-[var(--fg)] cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className="h-3 w-3" />
                      {retryingJobId === job.id ? 'Retrying...' : 'Retry'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === 'consent' && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-6">
          <div className="space-y-3">
            <h2 className="text-base font-semibold text-[var(--fg)] inline-flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--fg)]" />
              Consent & data retention controls
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="consent-policy" className="block text-xs font-medium text-[var(--fg-secondary)]">
                  Consent policy
                </label>
                <select
                  id="consent-policy"
                  value={workspace.meeting.consentPolicy || 'host_or_all'}
                  disabled={savingPolicy}
                  onChange={(e) =>
                    void handleUpdatePolicy({
                      consentPolicy: e.target.value as 'host_or_all' | 'all_active',
                    })
                  }
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg)]"
                >
                  <option value="host_or_all">Host consent required</option>
                  <option value="all_active">All active participants must consent</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="retention-days" className="block text-xs font-medium text-[var(--fg-secondary)]">
                  Transcript retention (days)
                </label>
                <div className="flex gap-2">
                  <input
                    id="retention-days"
                    type="number"
                    min={7}
                    max={730}
                    value={retentionDraft}
                    onChange={(e) => setRetentionDraft(Number(e.target.value))}
                    className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--fg)]"
                  />
                  <button
                    type="button"
                    disabled={savingPolicy}
                    onClick={() => void handleUpdatePolicy({ retentionDays: retentionDraft })}
                    className="rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] text-xs font-semibold px-3 py-2 cursor-pointer"
                  >
                    Save
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="border-t border-[var(--border)] pt-4 space-y-2">
            <h3 className="text-sm font-semibold text-[var(--fg)]">Immutable consent history</h3>
            {!workspace.consentEvents || workspace.consentEvents.length === 0 ? (
              <p className="text-xs text-[var(--fg-muted)]">No consent events recorded yet.</p>
            ) : (
              <div className="divide-y divide-[var(--border)]">
                {workspace.consentEvents.map((ev) => (
                  <div key={ev.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-[var(--fg)]">
                      {ev.participantName}{' '}
                      <span className="text-[var(--fg)] font-mono">{ev.action}</span>
                      {ev.reason ? ` — ${ev.reason}` : ''}
                    </span>
                    <span className="text-[var(--fg-muted)] tabular-nums">
                      {new Date(ev.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Share Modal */}
      {showShareModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4 no-print">
          <form
            onSubmit={handleShare}
            className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4"
          >
            <h2 className="text-lg font-bold text-[var(--fg)]">Share approved meeting notes</h2>
            <p className="text-xs text-[var(--fg-secondary)]">
              Recipients with Meetup accounts will receive an instant notification.
            </p>
            <div>
              <label htmlFor="share-emails" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
                Email addresses (comma-separated)
              </label>
              <input
                id="share-emails"
                type="text"
                required
                value={shareEmails}
                onChange={(e) => setShareEmails(e.target.value)}
                placeholder="daniel.okafor@meetup.demo, priya.sharma@meetup.demo"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-sm text-[var(--fg)]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowShareModal(false)}
                className="rounded-lg border border-[var(--border)] px-4 py-2 text-xs text-[var(--fg-secondary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] font-semibold px-4 py-2 text-xs cursor-pointer"
              >
                Send notes
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function SpeakerEditor({
  speaker,
  participants,
  onRename,
}: {
  speaker: TranscriptSpeaker;
  participants: MeetingParticipant[];
  onRename: (name: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(speaker.displayName);

  if (editing) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onRename(val);
          setEditing(false);
        }}
        className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-[#CFFF74] bg-[var(--bg)] p-1"
      >
        {participants.length > 0 && (
          <select
            aria-label="Map speaker to participant"
            defaultValue=""
            onChange={(e) => {
              if (e.target.value) setVal(e.target.value);
            }}
            className="rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[11px] text-[var(--fg)]"
          >
            <option value="">Map participant...</option>
            {participants.map((p) => (
              <option key={p.id} value={p.displayName}>
                {p.displayName}
              </option>
            ))}
          </select>
        )}
        <input
          type="text"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          className="w-28 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-xs text-[var(--fg)]"
          autoFocus
        />
        <button type="submit" className="text-[11px] text-[var(--fg)] font-semibold px-1 cursor-pointer">
          Verify
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="text-[11px] text-[var(--fg-muted)] px-1 cursor-pointer"
        >
          Cancel
        </button>
      </form>
    );
  }

  const confClass =
    speaker.confidence === 'verified'
      ? 'border-[var(--border-strong)] text-[var(--fg)]'
      : speaker.confidence === 'unassigned'
        ? 'border-[var(--border-strong)] text-[var(--fg)]'
        : 'border-[var(--border)] text-[var(--fg-secondary)]';

  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      className={`text-xs hover:text-[var(--fg)] border rounded-md px-2 py-1 cursor-pointer ${confClass}`}
    >
      {speaker.displayName} · {speaker.confidence}
    </button>
  );
}
