import { useId, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { motion } from 'framer-motion';
import { useTheme, type ThemeMode } from '../lib/theme';

const SPRING_SNAP = { type: 'spring' as const, stiffness: 320, damping: 24, mass: 0.75 };
const SPRING_MORPH = { type: 'spring' as const, stiffness: 250, damping: 20, mass: 0.8 };

const RAY_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315];

function applyThemeWithRipple(
  nextTheme: ThemeMode,
  currentTheme: ThemeMode,
  setTheme: (mode: ThemeMode) => void,
  triggerEl: HTMLElement | null,
) {
  if (nextTheme === currentTheme) return;

  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => {
      ready: Promise<void>;
      finished: Promise<void>;
    };
  };
  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  if (typeof doc.startViewTransition !== 'function' || reducedMotion || !triggerEl) {
    setTheme(nextTheme);
    return;
  }

  const rect = triggerEl.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const maxRadius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y),
  );

  // Set direction hint so CSS z-index stacks the expanding theme layer on top
  document.documentElement.dataset.themeTransition = nextTheme;

  const transition = doc.startViewTransition(() => {
    flushSync(() => {
      setTheme(nextTheme);
    });
  });

  transition.ready
    .then(() => {
      document.documentElement.animate(
        {
          clipPath: [
            `circle(0px at ${x}px ${y}px)`,
            `circle(${Math.ceil(maxRadius)}px at ${x}px ${y}px)`,
          ],
        },
        {
          duration: 540,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          pseudoElement: '::view-transition-new(root)',
        },
      );
    })
    .catch(() => {
      // Gracefully ignore interrupted transitions
    });

  transition.finished
    .finally(() => {
      delete document.documentElement.dataset.themeTransition;
    })
    .catch(() => {});
}

export function SunMoonMorphIcon({
  isDark,
  size = 16,
  className = '',
}: {
  isDark: boolean;
  size?: number;
  className?: string;
}) {
  const maskId = useId();

  return (
    <motion.svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      initial={false}
      animate={{ rotate: isDark ? 40 : 0 }}
      transition={SPRING_MORPH}
    >
      <defs>
        <mask id={maskId}>
          <rect x="0" y="0" width="24" height="24" fill="white" />
          <motion.circle
            r="6.2"
            fill="black"
            initial={false}
            animate={{
              cx: isDark ? 15.2 : 27,
              cy: isDark ? 7.2 : -3,
            }}
            transition={SPRING_MORPH}
          />
        </mask>
      </defs>

      {/* Core sun / eclipsed moon disc */}
      <motion.circle
        cx="12"
        cy="12"
        fill="currentColor"
        mask={`url(#${maskId})`}
        initial={false}
        animate={{
          r: isDark ? 7.2 : 4.8,
        }}
        transition={SPRING_MORPH}
      />

      {/* Radiating sun rays that spin & collapse into the moon */}
      <motion.g
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        initial={false}
        animate={{
          opacity: isDark ? 0 : 1,
          scale: isDark ? 0.35 : 1,
          rotate: isDark ? 90 : 0,
        }}
        transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
        style={{ transformOrigin: '12px 12px' }}
      >
        {RAY_ANGLES.map((deg) => (
          <line
            key={deg}
            x1="12"
            y1="2.2"
            x2="12"
            y2="4.3"
            transform={`rotate(${deg} 12 12)`}
          />
        ))}
      </motion.g>

      {/* Twinkling stars for dark mode */}
      <motion.path
        d="M19 3.5L19.45 4.8L20.75 5.25L19.45 5.7L19 7L18.55 5.7L17.25 5.25L18.55 4.8L19 3.5Z"
        fill="currentColor"
        initial={false}
        animate={{
          opacity: isDark ? 1 : 0,
          scale: isDark ? 1 : 0,
          rotate: isDark ? -40 : 0,
        }}
        transition={{ ...SPRING_SNAP, delay: isDark ? 0.14 : 0 }}
        style={{ transformOrigin: '19px 5.25px' }}
      />
      <motion.circle
        cx="5.2"
        cy="6.2"
        r="0.95"
        fill="currentColor"
        initial={false}
        animate={{
          opacity: isDark ? 0.85 : 0,
          scale: isDark ? 1 : 0,
        }}
        transition={{ ...SPRING_SNAP, delay: isDark ? 0.22 : 0 }}
        style={{ transformOrigin: '5.2px 6.2px' }}
      />
    </motion.svg>
  );
}

export function ThemeToggle({
  variant = 'pill',
  className = '',
}: {
  variant?: 'pill' | 'icon' | 'segmented';
  className?: string;
}) {
  const { theme, setTheme } = useTheme();
  const isDark = theme === 'dark';

  function handleToggle(e: MouseEvent<HTMLButtonElement>) {
    const next: ThemeMode = isDark ? 'light' : 'dark';
    applyThemeWithRipple(next, theme, setTheme, e.currentTarget);
  }

  function handleSelect(next: ThemeMode, e: MouseEvent<HTMLButtonElement>) {
    applyThemeWithRipple(next, theme, setTheme, e.currentTarget);
  }

  if (variant === 'segmented') {
    return (
      <div
        role="group"
        aria-label="Theme preference"
        className={`relative inline-flex items-center p-1 rounded-xl bg-[var(--surface-muted)] border border-[var(--border)] ${className}`}
      >
        {(['light', 'dark'] as const).map((option) => {
          const active = theme === option;
          const optionIsDark = option === 'dark';
          return (
            <motion.button
              key={option}
              type="button"
              onClick={(e) => handleSelect(option, e)}
              aria-pressed={active}
              whileTap={{ scale: 0.96 }}
              className={`relative z-10 inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'text-[var(--primary-btn-fg)]'
                  : 'text-[var(--fg-secondary)] hover:text-[var(--fg)]'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="meetup-theme-seg-pill"
                  transition={SPRING_SNAP}
                  className="absolute inset-0 -z-10 rounded-lg bg-[var(--primary-btn-bg)] shadow-sm"
                />
              )}
              <SunMoonMorphIcon isDark={optionIsDark} size={14} />
              <span className="capitalize">{option}</span>
            </motion.button>
          );
        })}
      </div>
    );
  }

  if (variant === 'icon') {
    return (
      <motion.button
        type="button"
        onClick={handleToggle}
        aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
        title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
        whileHover={{ scale: 1.06 }}
        whileTap={{ scale: 0.88 }}
        transition={SPRING_SNAP}
        className={`relative h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] text-[var(--fg)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] cursor-pointer overflow-hidden ${className}`}
      >
        <SunMoonMorphIcon isDark={isDark} size={16} />
      </motion.button>
    );
  }

  // Default: Animated celestial sliding pill switch
  return (
    <motion.button
      type="button"
      role="switch"
      aria-checked={isDark}
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      onClick={handleToggle}
      whileHover={{ scale: 1.03 }}
      whileTap={{ scale: 0.94 }}
      transition={SPRING_SNAP}
      className={`group relative inline-flex h-8 w-[60px] items-center rounded-full border border-[var(--border-strong)]/45 bg-[var(--surface-muted)] p-1 transition-colors duration-300 hover:border-[var(--border-strong)] cursor-pointer shrink-0 overflow-hidden ${className}`}
    >
      {/* Subtle ambient celestial track tint */}
      <motion.span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-full"
        initial={false}
        animate={{
          opacity: isDark ? 1 : 0.7,
          background: isDark
            ? 'radial-gradient(circle at 75% 50%, rgba(207,255,116,0.22), transparent 65%)'
            : 'radial-gradient(circle at 25% 50%, rgba(207,255,116,0.55), transparent 65%)',
        }}
        transition={{ duration: 0.4 }}
      />

      {/* Micro star dots visible on the left side when in dark mode */}
      <motion.span
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 top-2 h-1 w-1 rounded-full bg-[var(--accent)]"
        initial={false}
        animate={{ opacity: isDark ? 0.75 : 0, scale: isDark ? 1 : 0 }}
        transition={{ ...SPRING_SNAP, delay: isDark ? 0.1 : 0 }}
      />
      <motion.span
        aria-hidden="true"
        className="pointer-events-none absolute left-4.5 bottom-2 h-[3px] w-[3px] rounded-full bg-[var(--accent)]"
        initial={false}
        animate={{ opacity: isDark ? 0.55 : 0, scale: isDark ? 1 : 0 }}
        transition={{ ...SPRING_SNAP, delay: isDark ? 0.18 : 0 }}
      />

      {/* Micro sun horizon dot visible on the right side when in light mode */}
      <motion.span
        aria-hidden="true"
        className="pointer-events-none absolute right-2.5 h-1.5 w-1.5 rounded-full bg-[var(--fg-muted)]/40"
        initial={false}
        animate={{ opacity: isDark ? 0 : 1, scale: isDark ? 0 : 1 }}
        transition={SPRING_SNAP}
      />

      {/* Spring-sliding thumb with morphing Sun ↔ Moon */}
      <motion.span
        className="relative z-10 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--primary-btn-bg)] text-[var(--primary-btn-fg)] shadow-sm"
        initial={false}
        animate={{
          x: isDark ? 28 : 0,
        }}
        transition={SPRING_SNAP}
      >
        <SunMoonMorphIcon isDark={isDark} size={13} />
      </motion.span>
    </motion.button>
  );
}
