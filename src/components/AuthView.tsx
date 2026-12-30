import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Droplets,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  Sparkles,
  User,
  Video,
} from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase';
import { apiFetch, clearClientSession, setCsrfToken } from '../lib/api';
import { ThemeToggle } from './ThemeToggle';
import { FogGlassEntry } from './FogGlassEntry';
import type { UserProfile } from '../types/meetup';
import { evaluatePasswordStrength } from '../utils/meetupLogic';
import { MeetupLogo } from './BrandMark';

const HERO_IMAGE = '/src/assets/images/meetup_hero_studio_1798606646621.jpg';

type AuthMode = 'signin' | 'signup' | 'forgot' | 'reset' | 'verify';

const DODGE_QUIPS = [
  'Nope — fill in your details first!',
  'Too slow! Add a valid email & password.',
  'Catch me once everything is ready.',
  'Almost! Check the fields above.',
  'Still running until you finish typing.',
];

function isValidEmail(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim());
}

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
  const [showPassword, setShowPassword] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [heroError, setHeroError] = useState(false);
  const [showFogEntry, setShowFogEntry] = useState(true);
  const [welcomeUser, setWelcomeUser] = useState<UserProfile | null>(null);

  // Runaway submit button state
  const runwayRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const dodgeSideRef = useRef<1 | -1>(1);
  const dodgeCountRef = useRef(0);
  const [dodgeOffset, setDodgeOffset] = useState<{ x: number; y: number; rotate: number }>({
    x: 0,
    y: 0,
    rotate: 0,
  });
  const [dodgeQuip, setDodgeQuip] = useState('');

  const pwStrength = evaluatePasswordStrength(password);

  const isRunawayMode = mode === 'signin' || mode === 'signup';
  const missingHint = useMemo(() => {
    if (mode === 'signin') {
      if (!email.trim() && !password) return 'Enter your email & password to catch the button';
      if (!isValidEmail(email)) return 'Enter a valid work email address';
      if (password.length < 8) return 'Password needs at least 8 characters';
      return '';
    }
    if (mode === 'signup') {
      if (name.trim().length < 2) return 'Enter your full name first';
      if (!isValidEmail(email)) return 'Enter a valid work email address';
      if (!pwStrength.valid) return 'Password needs at least 8 characters';
      return '';
    }
    return '';
  }, [mode, name, email, password, pwStrength.valid]);

  const isReadyToCatch = !isRunawayMode || missingHint === '';

  // Snap button smoothly back home whenever the form becomes valid or mode changes
  useEffect(() => {
    if (isReadyToCatch || busy) {
      dodgeSideRef.current = 1;
      dodgeCountRef.current = 0;
      setDodgeOffset({ x: 0, y: 0, rotate: 0 });
      setDodgeQuip('');
    }
  }, [isReadyToCatch, busy]);

  function triggerDodge() {
    if (isReadyToCatch || busy) return;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      setDodgeQuip(missingHint);
      return;
    }

    const runwayW = runwayRef.current?.clientWidth ?? 340;
    const btnW = btnRef.current?.offsetWidth ?? 176;
    const maxShift = Math.max(48, Math.floor((runwayW - btnW) / 2) - 4);

    // Always leap to the opposite side so it never lands back under the cursor
    const nextSign: 1 | -1 = dodgeSideRef.current === 1 ? -1 : 1;
    dodgeSideRef.current = nextSign;
    const count = dodgeCountRef.current;
    dodgeCountRef.current = count + 1;

    const intensity = 0.78 + ((count * 37) % 22) / 100;
    const nextX = Math.round(nextSign * maxShift * Math.min(1, intensity));
    const nextY = count % 2 === 0 ? -4 : 4;
    const nextRotate = nextSign * (2.2 + (count % 3) * 0.9);

    setDodgeOffset({ x: nextX, y: nextY, rotate: nextRotate });
    setDodgeQuip(DODGE_QUIPS[count % DODGE_QUIPS.length]);
  }

  function switchMode(next: AuthMode) {
    setError('');
    setInfoMsg('');
    dodgeSideRef.current = 1;
    dodgeCountRef.current = 0;
    setDodgeOffset({ x: 0, y: 0, rotate: 0 });
    setDodgeQuip('');
    setMode(next);
  }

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
      setWelcomeUser(data.user);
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
      setWelcomeUser(data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to enter demo workspace.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (isRunawayMode && !isReadyToCatch) {
      triggerDodge();
      setError(missingHint);
      return;
    }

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
        setWelcomeUser(data.user);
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
        setWelcomeUser(data.user);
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
      <section className="relative lg:w-[54%] min-h-[380px] lg:min-h-screen overflow-hidden flex flex-col justify-between p-8 lg:p-12 bg-[#2F3A1D] border-b lg:border-b-0 lg:border-r border-[#CFFF74]/15">
        {!heroError ? (
          <img
            src={HERO_IMAGE}
            alt="Meetup architectural video conferencing studio"
            referrerPolicy="no-referrer"
            onError={() => setHeroError(true)}
            className="absolute inset-0 h-full w-full object-cover object-center opacity-22 mix-blend-luminosity scale-[1.02]"
          />
        ) : null}

        {/* Ambient botanical radial depth & subtle architectural grid */}
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(circle at 18% 15%, rgba(207,255,116,0.20), transparent 48%), radial-gradient(circle at 82% 84%, rgba(207,255,116,0.12), transparent 45%), linear-gradient(160deg, rgba(28,36,18,0.88) 0%, rgba(47,58,29,0.78) 52%, rgba(24,31,15,0.94) 100%)',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'linear-gradient(to right, #CFFF74 1px, transparent 1px), linear-gradient(to bottom, #CFFF74 1px, transparent 1px)',
            backgroundSize: '48px 48px',
          }}
        />

        {/* Top Bar */}
        <div className="relative z-10 flex items-center justify-between gap-4">
          <MeetupLogo size={32} inverted />
          <span className="text-[11px] font-medium text-[#CFFF74]/90 tracking-[0.12em] uppercase">
            Meet · Collaborate · Create
          </span>
        </div>

        {/* Main Hero Copy + Feature Glass Cards */}
        <div className="relative z-10 max-w-xl py-10 lg:py-0">
          <motion.h1
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
            className="text-4xl lg:text-[50px] font-bold leading-[1.06] tracking-tight text-[#EDF1E6]"
            style={{ textWrap: 'balance' }}
          >
            Video meetings that leave every team with{' '}
            <span className="text-[#CFFF74]">clear decisions.</span>
          </motion.h1>

          <motion.p
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
            className="mt-5 text-[15px] leading-relaxed text-[#D0DAC2] max-w-lg"
          >
            Host crisp multi-user video rooms, sketch together on a synchronized whiteboard, share
            private files, and turn conversations into host-approved AI notes.
          </motion.p>

          {/* Elevated Preview Feature Cards */}
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="mt-9 grid grid-cols-1 sm:grid-cols-3 gap-3.5"
          >
            <div className="rounded-xl border border-[#CFFF74]/18 bg-[#1E2614]/55 backdrop-blur-sm p-4">
              <div className="h-8 w-8 rounded-lg bg-[#CFFF74]/15 border border-[#CFFF74]/25 flex items-center justify-center mb-3">
                <Video className="h-4 w-4 text-[#CFFF74]" />
              </div>
              <p className="text-sm font-semibold text-[#EDF1E6]">LiveKit rooms</p>
              <p className="text-xs text-[#B6C2A8] mt-1 leading-relaxed">
                HD video, screen share, and instant Socket.IO events.
              </p>
            </div>
            <div className="rounded-xl border border-[#CFFF74]/18 bg-[#1E2614]/55 backdrop-blur-sm p-4">
              <div className="h-8 w-8 rounded-lg bg-[#CFFF74]/15 border border-[#CFFF74]/25 flex items-center justify-center mb-3">
                <FileText className="h-4 w-4 text-[#CFFF74]" />
              </div>
              <p className="text-sm font-semibold text-[#EDF1E6]">Shared canvas</p>
              <p className="text-xs text-[#B6C2A8] mt-1 leading-relaxed">
                Persistent diagrams, sticky notes, and live cursors.
              </p>
            </div>
            <div className="rounded-xl border border-[#CFFF74]/18 bg-[#1E2614]/55 backdrop-blur-sm p-4">
              <div className="h-8 w-8 rounded-lg bg-[#CFFF74]/15 border border-[#CFFF74]/25 flex items-center justify-center mb-3">
                <Sparkles className="h-4 w-4 text-[#CFFF74]" />
              </div>
              <p className="text-sm font-semibold text-[#EDF1E6]">Honest AI notes</p>
              <p className="text-xs text-[#B6C2A8] mt-1 leading-relaxed">
                Decisions and uncertain dates flagged for host approval.
              </p>
            </div>
          </motion.div>
        </div>

        {/* Footer trust strip */}
        <div className="relative z-10 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[#B6C2A8]">
          <span className="inline-flex items-center gap-1.5 text-[#EDF1E6]/90">
            <ShieldCheck className="h-3.5 w-3.5 text-[#CFFF74]" />
            DTLS-SRTP transport encryption
          </span>
          <span aria-hidden="true" className="text-[#CFFF74]/40">·</span>
          <span>Host-approved AI summaries</span>
          <span aria-hidden="true" className="text-[#CFFF74]/40">·</span>
          <span>PostgreSQL workspace persistence</span>
        </div>
      </section>

      {/* Right Authentication Form Panel */}
      <section className="relative flex-1 flex items-center justify-center p-6 sm:p-10 lg:p-14 bg-[var(--bg)] overflow-hidden">
        {/* Soft decorative radial glow behind auth card */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 h-80 w-80 rounded-full blur-3xl opacity-35"
          style={{
            background: 'radial-gradient(circle, rgba(207,255,116,0.55) 0%, transparent 70%)',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 -left-24 h-72 w-72 rounded-full blur-3xl opacity-20"
          style={{
            background: 'radial-gradient(circle, rgba(47,58,29,0.5) 0%, transparent 70%)',
          }}
        />

        {/* Fog Glass Replay & Animated Celestial Theme Toggle */}
        <div className="absolute top-5 right-5 z-20 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowFogEntry(true)}
            title="Replay fogged glass entry"
            aria-label="Replay fogged glass entry"
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-full border border-[var(--border)] bg-[var(--surface)]/90 text-xs font-medium text-[var(--fg-secondary)] hover:text-[var(--fg)] hover:border-[var(--border-strong)] backdrop-blur-sm transition-colors cursor-pointer"
          >
            <Droplets className="h-3.5 w-3.5 text-[var(--accent-text)]" />
            <span className="hidden sm:inline">Fog</span>
          </button>
          <ThemeToggle variant="pill" />
        </div>

        <motion.div
          initial={{ opacity: 0, y: 14, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
          className="relative z-10 w-full max-w-[440px] rounded-2xl border border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-sm p-7 sm:p-9 shadow-[0_18px_50px_-24px_rgba(47,58,29,0.28)]"
        >
          {/* Animated Sign In / Create Account Tab Switcher */}
          {(mode === 'signin' || mode === 'signup') && (
            <div
              role="tablist"
              aria-label="Authentication mode"
              className="mb-6 grid grid-cols-2 p-1 rounded-xl bg-[var(--surface-muted)] border border-[var(--border)]"
            >
              {(['signin', 'signup'] as const).map((tab) => {
                const active = mode === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => switchMode(tab)}
                    className={`relative z-10 rounded-lg py-2 text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'text-[var(--primary-btn-fg)]'
                        : 'text-[var(--fg-secondary)] hover:text-[var(--fg)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="auth-mode-pill"
                        transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                        className="absolute inset-0 -z-10 rounded-lg bg-[var(--primary-btn-bg)] shadow-xs"
                      />
                    )}
                    {tab === 'signin' ? 'Sign in' : 'Create account'}
                  </button>
                );
              })}
            </div>
          )}

          <div className="mb-6">
            <h2 className="text-2xl font-bold tracking-tight text-[var(--fg)]">
              {mode === 'signin'
                ? 'Welcome back'
                : mode === 'signup'
                  ? 'Create your workspace'
                  : mode === 'forgot'
                    ? 'Reset your password'
                    : mode === 'reset'
                      ? 'Set a new password'
                      : 'Verify your email'}
            </h2>
            <p className="text-sm text-[var(--fg-secondary)] mt-1">
              {mode === 'signin'
                ? 'Sign in with Google, email, or explore a sandbox preview.'
                : mode === 'signup'
                  ? 'Start collaborating in seconds. Passwords use Argon2id hashing.'
                  : 'Enter your details below to complete verification.'}
            </p>
          </div>

          <AnimatePresence initial={false}>
            {error && (
              <motion.div
                key="auth-err"
                role="alert"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                className="mb-5 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-xs font-medium text-[var(--danger-fg)]"
              >
                {error}
              </motion.div>
            )}

            {infoMsg && (
              <motion.div
                key="auth-info"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                className="mb-5 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-muted)] px-4 py-3 text-xs text-[var(--fg)] flex items-start gap-2.5"
              >
                <CheckCircle2 className="h-4 w-4 text-[var(--accent-text)] shrink-0 mt-0.5" />
                <span className="break-words">{infoMsg}</span>
              </motion.div>
            )}
          </AnimatePresence>

          {(mode === 'signin' || mode === 'signup') && (
            <>
              <motion.button
                type="button"
                onClick={handleGoogle}
                disabled={busy}
                whileTap={{ scale: 0.98 }}
                className="w-full flex items-center justify-center gap-3 rounded-xl bg-[var(--bg)] text-[var(--fg)] font-semibold text-sm py-3 px-4 border border-[var(--border-strong)]/60 hover:border-[var(--border-strong)] hover:bg-[var(--surface-muted)] transition-colors cursor-pointer disabled:opacity-60"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81Z"
                  />
                </svg>
                Continue with Google
              </motion.button>

              <div className="my-5 flex items-center gap-3 text-[11px] uppercase tracking-wider text-[var(--fg-muted)]">
                <span className="h-px flex-1 bg-[var(--border)]" />
                <span>or with email</span>
                <span className="h-px flex-1 bg-[var(--border)]" />
              </div>
            </>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <AnimatePresence initial={false} mode="popLayout">
              {mode === 'signup' && (
                <motion.div
                  key="name-field"
                  initial={{ opacity: 0, y: -8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.18 }}
                >
                  <label
                    htmlFor="auth-name"
                    className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5"
                  >
                    Full name
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--fg-muted)]" />
                    <input
                      id="auth-name"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Alex Rivera"
                      className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] pl-10 pr-3.5 py-2.5 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none transition-colors"
                    />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {(mode === 'signin' || mode === 'signup' || mode === 'forgot') && (
              <div>
                <label
                  htmlFor="auth-email"
                  className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5"
                >
                  Work email
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--fg-muted)]" />
                  <input
                    id="auth-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@company.com"
                    className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] pl-10 pr-9 py-2.5 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none transition-colors"
                  />
                  {isValidEmail(email) && (
                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 rounded-full bg-[var(--accent)] text-[#2F3A1D] flex items-center justify-center">
                      <Check className="h-2.5 w-2.5 stroke-[3]" />
                    </span>
                  )}
                </div>
              </div>
            )}

            {(mode === 'reset' || mode === 'verify') && (
              <div>
                <label
                  htmlFor="auth-token"
                  className="block text-xs font-medium text-[var(--fg-secondary)] mb-1.5"
                >
                  {mode === 'reset' ? 'Reset code' : 'Verification code'}
                </label>
                <input
                  id="auth-token"
                  type="text"
                  required
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Paste code"
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-sm font-mono text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                />
              </div>
            )}

            {(mode === 'signin' || mode === 'signup' || mode === 'reset') && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="auth-password"
                    className="block text-xs font-medium text-[var(--fg-secondary)]"
                  >
                    {mode === 'reset' ? 'New password' : 'Password'}
                  </label>
                  {mode === 'signin' && (
                    <button
                      type="button"
                      onClick={() => switchMode('forgot')}
                      className="text-xs font-medium text-[var(--fg)] underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-[var(--accent-text)] cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--fg-muted)]" />
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] pl-10 pr-10 py-2.5 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] focus:border-[var(--border-strong)] focus:outline-none transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--fg-muted)] hover:text-[var(--fg)] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>

                {(mode === 'signup' || mode === 'reset') && password.length > 0 && (
                  <div className="mt-2 flex items-center justify-between gap-3">
                    <div className="flex-1 flex gap-1">
                      {[1, 2, 3, 4].map((seg) => {
                        const filled =
                          pwStrength.label === 'Strong'
                            ? 4
                            : pwStrength.label === 'Fair'
                              ? 3
                              : pwStrength.label === 'Weak'
                                ? 2
                                : 1;
                        return (
                          <span
                            key={seg}
                            className={`h-1 flex-1 rounded-full transition-colors ${
                              seg <= filled ? 'bg-[var(--primary-btn-bg)]' : 'bg-[var(--border)]'
                            }`}
                          />
                        );
                      })}
                    </div>
                    <span className="text-[11px] font-semibold text-[var(--fg)] shrink-0">
                      {pwStrength.label}
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Runaway Submit Button Runway */}
            <div className="pt-1">
              <div
                ref={runwayRef}
                className="relative flex items-center justify-center min-h-[48px] w-full overflow-visible"
              >
                <motion.button
                  ref={btnRef}
                  type="submit"
                  disabled={busy}
                  onPointerEnter={(e) => {
                    if (e.pointerType === 'mouse') triggerDodge();
                  }}
                  animate={{
                    x: dodgeOffset.x,
                    y: dodgeOffset.y,
                    rotate: dodgeOffset.rotate,
                  }}
                  transition={{
                    type: 'spring',
                    stiffness: 420,
                    damping: 22,
                    mass: 0.55,
                  }}
                  whileTap={{ scale: 0.96 }}
                  className={`inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--primary-btn-bg)] hover:bg-[var(--primary-btn-hover)] text-[var(--primary-btn-fg)] font-semibold text-sm py-2.5 transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shadow-sm ${
                    isReadyToCatch ? 'w-full px-6' : 'w-auto px-5'
                  }`}
                >
                  {busy
                    ? 'Please wait...'
                    : mode === 'signin'
                      ? isReadyToCatch
                        ? 'Sign in now'
                        : 'Catch me!'
                      : mode === 'signup'
                        ? isReadyToCatch
                          ? 'Create account'
                          : 'Fill details!'
                        : mode === 'forgot'
                          ? 'Send reset code'
                          : mode === 'reset'
                            ? 'Update password'
                            : 'Verify email'}
                  {isReadyToCatch && !busy && isRunawayMode ? (
                    <Check className="h-4 w-4" />
                  ) : (
                    <ArrowRight className="h-4 w-4" />
                  )}
                </motion.button>
              </div>

              <div className="min-h-[18px] mt-1.5 text-center">
                <AnimatePresence mode="wait">
                  {dodgeQuip && !isReadyToCatch ? (
                    <motion.p
                      key={dodgeQuip}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.16 }}
                      className="text-[11px] font-medium text-[var(--accent-text)]"
                    >
                      {dodgeQuip}
                    </motion.p>
                  ) : isRunawayMode && isReadyToCatch ? (
                    <motion.p
                      key="ready"
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.16 }}
                      className="text-[11px] font-medium text-[var(--fg-secondary)]"
                    >
                      Locked in and ready — click to continue.
                    </motion.p>
                  ) : null}
                </AnimatePresence>
              </div>
            </div>
          </form>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--fg-secondary)]">
            {mode === 'signin' ? (
              <>
                <button
                  type="button"
                  onClick={() => switchMode('signup')}
                  className="hover:text-[var(--fg)] font-medium underline decoration-[var(--border-strong)] underline-offset-4 cursor-pointer"
                >
                  New to Meetup? Create account
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('verify')}
                  className="hover:text-[var(--fg)] font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <KeyRound className="h-3 w-3" />
                  Verify code
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className="text-[var(--fg)] font-medium underline decoration-[var(--border-strong)] underline-offset-4 cursor-pointer"
              >
                Back to sign in
              </button>
            )}
          </div>

          {/* Development demo accounts */}
          <div className="mt-7 pt-5 border-t border-[var(--border)]">
            <p className="text-[11px] font-medium text-[var(--fg-muted)] uppercase tracking-wider mb-3">
              Quick sandbox preview
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <motion.button
                type="button"
                onClick={() => handleDemo('host')}
                disabled={busy}
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.98 }}
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-muted)] hover:border-[var(--border-strong)] px-3.5 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-60"
              >
                <span className="block text-sm font-semibold text-[var(--fg)]">Demo Host</span>
                <span className="block text-[11px] text-[var(--fg-muted)] mt-0.5 truncate">
                  maya.lin@meetup.demo
                </span>
              </motion.button>
              <motion.button
                type="button"
                onClick={() => handleDemo('admin')}
                disabled={busy}
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.98 }}
                className="rounded-xl border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-muted)] hover:border-[var(--border-strong)] px-3.5 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-60"
              >
                <span className="block text-sm font-semibold text-[var(--fg)]">Demo Admin</span>
                <span className="block text-[11px] text-[var(--fg-muted)] mt-0.5 truncate">
                  admin@meetup.demo
                </span>
              </motion.button>
            </div>
          </div>
        </motion.div>
      </section>

      {showFogEntry && !welcomeUser && (
        <FogGlassEntry
          mode="entry"
          onComplete={() => setShowFogEntry(false)}
        />
      )}

      {welcomeUser && (
        <FogGlassEntry
          mode="welcome"
          userName={welcomeUser.name}
          onComplete={() => onAuthenticated(welcomeUser)}
        />
      )}
    </div>
  );
}
