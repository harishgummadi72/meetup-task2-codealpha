import nodemailer from 'nodemailer';
import { logEvent } from './logger.ts';

export interface MeetingNoteEmailPayload {
  to: string;
  meetingTitle: string;
  meetingCode: string;
  note: {
    executiveSummary: string;
    discussionPoints: string[];
    decisions: Array<{ text: string; uncertain: boolean; owner?: string }>;
    pendingQuestions: string[];
    followUps: string[];
    uncertainFlags: string[];
    status: string;
    currentVersion?: number | null;
  };
  actionItems: Array<{
    title: string;
    assigneeName: string;
    dueDate: string | null;
    uncertainDeadline: boolean;
    priority: string;
  }>;
  isHostCopy?: boolean;
  sharedByName?: string;
}

export interface EmailSendResult {
  sent: boolean;
  status: 'sent' | 'not_configured' | 'failed';
  error?: string;
}

function getSmtpConfig() {
  const host = process.env['SMTP_HOST']?.trim() || '';
  const port = Number(process.env['SMTP_PORT'] || 587) || 587;
  const user = process.env['SMTP_USER']?.trim() || '';
  const pass = process.env['SMTP_PASS']?.trim() || '';
  const from = process.env['SMTP_FROM']?.trim() || user || 'no-reply@meetup.local';
  const secure =
    String(process.env['SMTP_SECURE'] || '').toLowerCase() === 'true' || port === 465;
  return { host, port, user, pass, from, secure };
}

export function isSmtpConfigured(): boolean {
  const cfg = getSmtpConfig();
  return Boolean(cfg.host && cfg.from && (!cfg.user || cfg.pass));
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildMeetingNotesEmailContent(payload: MeetingNoteEmailPayload): {
  subject: string;
  text: string;
  html: string;
} {
  const versionLabel = `v${payload.note.currentVersion || 1}`;
  const subject = payload.isHostCopy
    ? `[Meetup] Your AI notes for "${payload.meetingTitle}" (${versionLabel})`
    : `[Meetup] ${payload.sharedByName || 'Meeting host'} shared notes for "${payload.meetingTitle}"`;

  const lines: string[] = [
    `Meeting: ${payload.meetingTitle} (${payload.meetingCode})`,
    `Status: ${payload.note.status} (${versionLabel})`,
    '',
    'Executive Summary',
    payload.note.executiveSummary,
    '',
  ];

  if (payload.note.discussionPoints.length > 0) {
    lines.push('Key Discussion Points');
    for (const pt of payload.note.discussionPoints) lines.push(`- ${pt}`);
    lines.push('');
  }
  if (payload.note.decisions.length > 0) {
    lines.push('Decisions Made');
    for (const d of payload.note.decisions) {
      lines.push(`- ${d.text}${d.uncertain ? ' [Needs confirmation]' : ''}${d.owner ? ` (Owner: ${d.owner})` : ''}`);
    }
    lines.push('');
  }
  if (payload.actionItems.length > 0) {
    lines.push('Action Items');
    for (const a of payload.actionItems) {
      const due = a.dueDate ? `, due ${a.dueDate}${a.uncertainDeadline ? ' [tentative]' : ''}` : '';
      lines.push(`- [${a.priority.toUpperCase()}] ${a.title} — ${a.assigneeName}${due}`);
    }
    lines.push('');
  }
  if (payload.note.pendingQuestions.length > 0) {
    lines.push('Pending Questions');
    for (const q of payload.note.pendingQuestions) lines.push(`- ${q}`);
    lines.push('');
  }
  if (payload.note.followUps.length > 0) {
    lines.push('Follow-Up Requirements');
    for (const f of payload.note.followUps) lines.push(`- ${f}`);
    lines.push('');
  }
  if (payload.note.uncertainFlags.length > 0) {
    lines.push('Flagged for Review');
    for (const u of payload.note.uncertainFlags) lines.push(`- ${u}`);
    lines.push('');
  }

  const listHtml = (items: string[]) =>
    `<ul style="margin:6px 0 16px 18px;padding:0;color:#2F3A1D;">${items
      .map((i) => `<li style="margin:4px 0;">${escapeHtml(i)}</li>`)
      .join('')}</ul>`;

  const html = `
  <div style="font-family:Inter,Arial,sans-serif;max-width:640px;margin:0 auto;background:#F3F5F0;padding:24px;color:#2F3A1D;">
    <div style="background:#2F3A1D;color:#EDF1E6;padding:18px 22px;border-radius:10px 10px 0 0;">
      <div style="font-size:12px;color:#CFFF74;font-weight:600;letter-spacing:0.04em;">MEETUP AI NOTES · ${escapeHtml(payload.meetingCode)}</div>
      <h1 style="margin:6px 0 2px 0;font-size:20px;color:#EDF1E6;">${escapeHtml(payload.meetingTitle)}</h1>
      <div style="font-size:12px;color:#B6C2A8;">Status: ${escapeHtml(payload.note.status)} · ${escapeHtml(versionLabel)}</div>
    </div>
    <div style="background:#FAFBF8;padding:22px;border:1px solid #D2DAC8;border-top:none;border-radius:0 0 10px 10px;">
      <h2 style="font-size:14px;margin:0 0 6px 0;">Executive summary</h2>
      <p style="font-size:14px;line-height:1.6;margin:0 0 16px 0;">${escapeHtml(payload.note.executiveSummary)}</p>
      ${
        payload.note.discussionPoints.length > 0
          ? `<h2 style="font-size:14px;margin:14px 0 4px 0;">Key discussion points</h2>${listHtml(payload.note.discussionPoints)}`
          : ''
      }
      ${
        payload.note.decisions.length > 0
          ? `<h2 style="font-size:14px;margin:14px 0 4px 0;">Decisions made</h2>${listHtml(
              payload.note.decisions.map(
                (d) =>
                  `${d.text}${d.uncertain ? ' [Needs confirmation]' : ''}${d.owner ? ` (Owner: ${d.owner})` : ''}`,
              ),
            )}`
          : ''
      }
      ${
        payload.actionItems.length > 0
          ? `<h2 style="font-size:14px;margin:14px 0 4px 0;">Action items</h2>${listHtml(
              payload.actionItems.map((a) => {
                const due = a.dueDate ? `, due ${a.dueDate}${a.uncertainDeadline ? ' [tentative]' : ''}` : '';
                return `[${a.priority.toUpperCase()}] ${a.title} — ${a.assigneeName}${due}`;
              }),
            )}`
          : ''
      }
      ${
        payload.note.pendingQuestions.length > 0
          ? `<h2 style="font-size:14px;margin:14px 0 4px 0;">Pending questions</h2>${listHtml(payload.note.pendingQuestions)}`
          : ''
      }
      ${
        payload.note.followUps.length > 0
          ? `<h2 style="font-size:14px;margin:14px 0 4px 0;">Follow-up requirements</h2>${listHtml(payload.note.followUps)}`
          : ''
      }
      ${
        payload.note.uncertainFlags.length > 0
          ? `<h2 style="font-size:14px;margin:14px 0 4px 0;">Flagged for review</h2>${listHtml(payload.note.uncertainFlags)}`
          : ''
      }
    </div>
  </div>`;

  return { subject, text: lines.join('\n'), html };
}

export async function sendMeetingNotesEmail(
  payload: MeetingNoteEmailPayload,
): Promise<EmailSendResult> {
  if (!isSmtpConfigured()) {
    return { sent: false, status: 'not_configured' };
  }
  const cfg = getSmtpConfig();
  try {
    const transporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      ...(cfg.user ? { auth: { user: cfg.user, pass: cfg.pass } } : {}),
    });
    const { subject, text, html } = buildMeetingNotesEmailContent(payload);
    await transporter.sendMail({
      from: cfg.from,
      to: payload.to,
      subject,
      text,
      html,
    });
    logEvent('info', 'mail.notes_sent', { code: payload.meetingCode, isHostCopy: Boolean(payload.isHostCopy) });
    return { sent: true, status: 'sent' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'smtp_error';
    logEvent('warn', 'mail.notes_failed', { code: payload.meetingCode, error: msg.slice(0, 160) });
    return { sent: false, status: 'failed', error: msg.slice(0, 160) };
  }
}
