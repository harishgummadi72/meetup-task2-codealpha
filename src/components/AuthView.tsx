import { useState, type FormEvent } from 'react';
import { motion } from 'framer-motion';
import { ArrowRight, CheckCircle2, KeyRound, ShieldCheck, Video, FileText, Sparkles } from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase';
import { apiFetch, clearClientSession, setCsrfToken } from '../lib/api';
import { ThemeToggle } from './ThemeToggle';
import type { UserProfile } from '../types/meetup';
import { evaluatePasswordStrength } from '../utils/meetupLogic';
import { MeetupLogo } from './BrandMark';

const HERO_IMAGE = '/src/assets/images/meetup_hero_studio_1798606646621.jpg';

type AuthMode = 'signin' | 'signup' | 'forgot' | 'reset' | 'verify';

export function AuthView({
  onAuthenticated,
  notify,
}: {
  onAuthenticated: (user: UserProfile) => void;
  notify: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [mode, setMode] = useState<AuthMode>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [heroError, setHeroError] = useState(false);

  const pwStrength = evaluatePasswordStrength(password);

  async function handleGoogle() {
    setError('');
    setBusy(true);
    try {
      const cred = await signInWithGoogle();
      const idToken = await cred.user.getIdToken();
      const data = await apiFetch<{ user: UserProfile; csrfToken?: string }>(
        '/api/auth/google-session',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${idToken}` },
        },
      );
      setCsrfToken(data.csrfToken);
      notify(`Welcome back, ${data.user.name}.`, 'success');
      onAuthenticated(data.user);
    } catch (err) {
      clearClientSession();
      setError(err instanceof Error ? err.message : 'Google sign-in was cancelled or failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDemo(persona: 'host' | 'admin') {
    setError('');
    setBusy(true);
    try {
      const data = await apiFetch<{ user: UserProfile; csrfToken?: string }>('/api/auth/demo', {
        method: 'POST',
        body: JSON.stringify({ persona }),
      });
      setCsrfToken(data.csrfToken);
      notify(
        persona === 'admin'
          ? 'Signed into development demo admin workspace.'
          : 'Signed into development demo host workspace.',
        'success',
      );
      onAuthenticated(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to enter demo workspace.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setInfoMsg('');
    setBusy(true);

    try {
      if (mode === 'signin') {
        const data = await apiFetch<{ user: UserProfile; csrfToken?: string }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setCsrfToken(data.csrfToken);
        notify(`Signed in as ${data.user.name}.`, 'success');
        onAuthenticated(data.user);
      } else if (mode === 'signup') {
        if (!pwStrength.valid) {
          setError('Password must be at least 8 characters long.');
          setBusy(false);
          return;
        }
        const data = await apiFetch<{
          user: UserProfile;
          csrfToken?: string;
          verificationPreviewToken?: string;
        }>('/api/auth/register', {
          method: 'POST',
          body: JSON.stringify({ name, email, password }),
        });
        setCsrfToken(data.csrfToken);
        if (data.verificationPreviewToken) {
          notify(`Account created. Verification code: ${data.verificationPreviewToken}`, 'info');
        } else {
          notify('Account created successfully.', 'success');
        }
        onAuthenticated(data.user);
      } else if (mode === 'forgot') {
        const data = await apiFetch<{ message: string; previewResetToken?: string }>(
          '/api/auth/forgot-password',
          {
            method: 'POST',
            body: JSON.stringify({ email }),
          },
        );
        setInfoMsg(
          data.previewResetToken
            ? `${data.message} Code: ${data.previewResetToken}`
            : data.message,
        );
        if (data.previewResetToken) {
          setTokenInput(data.previewResetToken);
          setMode('reset');
        }
      } else if (mode === 'reset') {
        const data = await apiFetch<{ message: string }>('/api/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({ token: tokenInput, newPassword: password }),
        });
        setInfoMsg(data.message);
        setPassword('');
        setMode('signin');
      } else if (mode === 'verify') {
        const data = await apiFetch<{ message: string }>('/api/auth/verify-email', {
          method: 'POST',
          body: JSON.stringify({ token: tokenInput }),
        });
        setInfoMsg(data.message);
        setMode('signin');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed. Please check your details.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--fg)] flex flex-col lg:flex-row">
      {/* Left Brand Editorial Panel */}
      <section className="relative lg:w-[54%] min-h-[340px] lg:min-h-screen overflow-hidden flex flex-col justify-between p-8 lg:p-12 bg-[#2F3A1D] border-b lg:border-b-0 lg:border-r border-[#CFFF74]/25">
        {!heroError ? (
          <img
            src={HERO_IMAGE}
            alt="Meetup architectural video conferencing studio"
            referrerPolicy="no-referrer"
            onError={() => setHeroError(true)}
            className="absolute inset-0 h-full w-full object-cover object-center opacity-25 mix-blend-luminosity"
          />
        ) : (
          <div
            className="absolute inset-0"
            style={{
              background:
                'radial-gradient(circle at 22% 18%, rgba(207,255,116,0.22), transparent 55%), linear-gradient(160deg, #2F3A1D 0%, #2F3A1D 100%)',
            }}
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#2F3A1D] via-[#2F3A1D]/82 to-[#2F3A1D]/62" />

        <div className="relative z-10 flex items-center justify-between">
          <MeetupLogo size={30} inverted />
          <span className="text-xs text-[#CFFF74] tracking-wide">Meet. Collaborate. Create.</span>
        </div>

        <div className="relative z-10 max-w-xl py-10 lg:py-0">
          <h1
            className="text-4xl lg:text-[46px] font-bold leading-[1.08] tracking-tight text-[#CFFF74]"
            style={{ textWrap: 'balance' }}
          >
            Video meetings that leave every team with clear decisions.
          </h1>
          <p className="mt-5 text-[15px] leading-relaxed text-[#CFFF74] max-w-lg">
            Conduct multi-user video conferences, co-draw on a synchronized whiteboard, share
            private documents, and generate consent-first AI notes grounded strictly in your
            conversation.
          </p>

          <div className="mt-9 grid grid-cols-1 sm:grid-cols-3 gap-6 pt-7 border-t border-[#CFFF74]/25">
            <div>
              <Video className="h-4 w-4 text-[#CFFF74] mb-2" />
              <p className="text-sm font-semibold text-[#CFFF74]">LiveKit SFU rooms</p>
              <p className="text-xs text-[#CFFF74] mt-1">HD video, screen share, and Socket.IO room events.</p>
            </div>
            <div>
              <FileText className="h-4 w-4 text-[#CFFF74] mb-2" />
              <p className="text-sm font-semibold text-[#CFFF74]">Shared canvas</p>
              <p className="text-xs text-[#CFFF74] mt-1">Persistent diagrams, sticky notes, and live cursors.</p>
            </div>
            <div>
              <Sparkles className="h-4 w-4 text-[#CFFF74] mb-2" />
              <p className="text-sm font-semibold text-[#CFFF74]">Honest AI notes</p>
              <p className="text-xs text-[#CFFF74] mt-1">Uncertain dates and decisions flagged for review.</p>
            </div>
          </div>
        </div>

        <div className="relative z-10 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#CFFF74]">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[#CFFF74]" />
            DTLS-SRTP transport encryption
          </span>
          <span aria-hidden="true">·</span>
          <span>Host-approved AI summaries</span>
          <span aria-hidden="true">·</span>
          <span>PostgreSQL workspace persistence</span>
        </div>
      </section>

      {/* Right Authentication Form Panel */}
      <section className="relative flex-1 flex items-center justify-center p-6 sm:p-10 lg:p-14 bg-[var(--bg)]">
        <div className="absolute top-5 right-5 z-20">
          <ThemeToggle variant="pill" />
        </div>
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2 }}
          className="w-full max-w-[420px] rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-7 sm:p-8 shadow-sm"
        >
          <div className="mb-7">
            <h2 className="text-2xl font-bold tracking-tight text-[var(--fg)]">
              {mode === 'signin'
                ? 'Sign in to Meetup'
                : mode === 'signup'
                  ? 'Create your workspace'
                  : mode === 'forgot'
                    ? 'Reset your password'
                    : mode === 'reset'
                      ? 'Set a new password'
                      : 'Verify your email'}
            </h2>
            <p className="text-sm text-[var(--fg-secondary)] mt-1.5">
              {mode === 'signin'
                ? 'Continue with Google, your email account, or a sandbox preview.'
                : mode === 'signup'
                  ? 'Accounts store passwords securely using Argon2id hashing.'
                  : 'Enter your details below to complete verification.'}
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger-fg)]"
            >
              {error}
            </div>
          )}

          {infoMsg && (
            <div className="mb-5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-muted)] px-4 py-3 text-sm text-[var(--fg)] flex items-start gap-2.5">
              <CheckCircle2 className="h-4 w-4 text-[var(--fg)] shrink-0 mt-0.5" />
              <span className="break-words">{infoMsg}</span>
            </div>
          )}

          {(mode === 'signin' || mode === 'signup') && (
            <>
              <button
                type="button"
                onClick={handleGoogle}
                disabled={busy}
                className="w-full flex items-center justify-center gap-3 rounded-lg bg-[var(--bg)] text-[var(--fg)] font-semibold text-sm py-3 px-4 border border-[var(--border-strong)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer disabled:opacity-60"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81Z"
                  />
                </svg>
                Continue with Google
              </button>

              <div className="my-5 flex items-center gap-3 text-xs text-[var(--fg-muted)]">
                <span className="h-px flex-1 bg-[var(--border)]" />
                <span>or use email</span>
                <span className="h-px flex-1 bg-[var(--border)]" />
              </div>
            </>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
                  Full name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                />
              </div>
            )}

            {(mode === 'signin' || mode === 'signup' || mode === 'forgot') && (
              <div>
                <label htmlFor="auth-email" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
                  Work email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                />
              </div>
            )}

            {(mode === 'reset' || mode === 'verify') && (
              <div>
                <label htmlFor="auth-token" className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5">
                  {mode === 'reset' ? 'Reset code' : 'Verification code'}
                </label>
                <input
                  id="auth-token"
                  type="text"
                  required
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Paste code"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm font-mono text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                />
              </div>
            )}

            {(mode === 'signin' || mode === 'signup' || mode === 'reset') && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="auth-password" className="block text-xs font-medium text-[var(--fg-secondary)]">
                    {mode === 'reset' ? 'New password' : 'Password'}
                  </label>
                  {mode === 'signin' && (
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setInfoMsg('');
                        setMode('forgot');
                      }}
                      className="text-xs font-medium text-[var(--fg)] underline decoration-[#2F3A1D] underline-offset-4 hover:decoration-[#2F3A1D] cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  id="auth-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                />
                {(mode === 'signup' || mode === 'reset') && password.length > 0 && (
                  <p className="mt-1.5 text-xs text-[var(--fg-secondary)]">
                    Strength: <span className="text-[var(--fg)] font-semibold">{pwStrength.label}</span>
                  </p>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--primary-btn-bg)] hover:bg-[var(--primary-btn-hover)] text-[var(--primary-btn-fg)] font-semibold text-sm py-2.5 px-4 transition-colors cursor-pointer disabled:opacity-60"
            >
              {busy
                ? 'Please wait...'
                : mode === 'signin'
                  ? 'Sign in with email'
                  : mode === 'signup'
                    ? 'Create account'
                    : mode === 'forgot'
                      ? 'Send reset code'
                      : mode === 'reset'
                        ? 'Update password'
                        : 'Verify email'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--fg-secondary)]">
            {mode === 'signin' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setInfoMsg('');
                    setMode('signup');
                  }}
                  className="hover:text-[var(--fg)] font-medium underline underline-offset-4 cursor-pointer"
                >
                  Create an account
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setInfoMsg('');
                    setMode('verify');
                  }}
                  className="hover:text-[var(--fg)] font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <KeyRound className="h-3 w-3" />
                  Verify email code
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setInfoMsg('');
                  setMode('signin');
                }}
                className="text-[var(--fg)] font-medium underline underline-offset-4 hover:decoration-[#2F3A1D] cursor-pointer"
              >
                Back to sign in
              </button>
            )}
          </div>

          {/* Clearly labelled development demo accounts */}
          <div className="mt-8 pt-6 border-t border-[var(--border)]">
            <p className="text-xs font-medium text-[var(--fg-secondary)] mb-3">
              Development demo accounts (isolated sandbox)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => handleDemo('host')}
                disabled={busy}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-muted)] hover:border-[var(--border-strong)] px-3.5 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-60"
              >
                <span className="block text-sm font-semibold text-[var(--fg)]">Demo Host</span>
                <span className="block text-[11px] text-[var(--fg-muted)] mt-0.5 truncate">maya.lin@meetup.demo</span>
              </button>
              <button
                type="button"
                onClick={() => handleDemo('admin')}
                disabled={busy}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-muted)] hover:border-[var(--border-strong)] px-3.5 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-60"
              >
                <span className="block text-sm font-semibold text-[var(--fg)]">Demo Admin</span>
                <span className="block text-[11px] text-[var(--fg-muted)] mt-0.5 truncate">admin@meetup.demo</span>
              </button>
            </div>
          </div>
        </motion.div>
      </section>
    </div>
  );
}
