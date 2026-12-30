import { useState } from 'react';

export function MeetupLogo({
  size = 28,
  showWordmark = true,
  inverted = false,
}: {
  size?: number;
  showWordmark?: boolean;
  inverted?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 select-none">
      <svg
        width={size}
        height={size}
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect width="36" height="36" rx="10" fill="#CFFF74" />
        <path
          d="M9.5 24.5V11.5L18 19.5L26.5 11.5V24.5"
          stroke="#2F3A1D"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="18" cy="11.5" r="2.2" fill="#2F3A1D" />
      </svg>
      {showWordmark && (
        <span
          className={`font-[Plus_Jakarta_Sans] text-[18px] font-bold tracking-tight ${
            inverted ? 'text-[#EDF1E6]' : 'text-[var(--fg)]'
          }`}
        >
          Meetup
        </span>
      )}
    </span>
  );
}

export function UserAvatar({
  name,
  src,
  size = 'md',
}: {
  name: string;
  src?: string | null;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  const [broken, setBroken] = useState(false);
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  const sizeClass =
    size === 'sm'
      ? 'h-7 w-7 text-[11px]'
      : size === 'lg'
        ? 'h-12 w-12 text-sm'
        : size === 'xl'
          ? 'h-20 w-20 text-xl'
          : 'h-9 w-9 text-xs';

  if (src && !broken) {
    return (
      <img
        src={src}
        alt={name}
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className={`${sizeClass} rounded-full object-cover object-top border border-[var(--border)] shrink-0 bg-[var(--surface-muted)]`}
      />
    );
  }

  return (
    <span
      className={`${sizeClass} rounded-full bg-[#2F3A1D] text-[#CFFF74] border border-[var(--border)] font-semibold inline-flex items-center justify-center shrink-0`}
      aria-label={name}
    >
      {initials || 'M'}
    </span>
  );
}
