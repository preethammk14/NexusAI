import { useId } from 'react';

type LogoSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface NexusLogoProps {
  size?: LogoSize;
  animated?: boolean;
  className?: string;
}

const SIZE_MAP: Record<LogoSize, number> = {
  xs: 22,
  sm: 28,
  md: 36,
  lg: 52,
  xl: 72,
};

export function NexusLogo({ size = 'sm', animated = false, className = '' }: NexusLogoProps) {
  const uid = useId().replace(/:/g, '');
  const px = SIZE_MAP[size];

  const bgId = `nexus-bg-${uid}`;
  const accentId = `nexus-accent-${uid}`;
  const coreId = `nexus-core-${uid}`;

  return (
    <svg
      width={px}
      height={px}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <defs>
        <linearGradient id={bgId} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0D162D" />
          <stop offset="100%" stopColor="#050811" />
        </linearGradient>
        <linearGradient id={accentId} x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#7C3AED" />
          <stop offset="52%" stopColor="#3B82F6" />
          <stop offset="100%" stopColor="#06B6D4" />
        </linearGradient>
        <radialGradient id={coreId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#22D3EE" stopOpacity="0.95" />
          <stop offset="60%" stopColor="#3B82F6" stopOpacity="0.4" />
          <stop offset="100%" stopColor="#7C3AED" stopOpacity="0" />
        </radialGradient>
      </defs>

      <rect
        x="3"
        y="3"
        width="58"
        height="58"
        rx="15"
        fill={`url(#${bgId})`}
        stroke={`url(#${accentId})`}
        strokeWidth="2"
      />

      <circle
        cx="32"
        cy="32"
        r="18"
        fill={`url(#${coreId})`}
        opacity="0.34"
        className={animated ? 'animate-pulse' : undefined}
      />

      <polygon
        points="32,12 49.3,22 49.3,42 32,52 14.7,42 14.7,22"
        stroke={`url(#${accentId})`}
        strokeWidth="2"
        strokeLinejoin="round"
        opacity="0.92"
      />

      <line x1="32" y1="32" x2="32" y2="12" stroke="#7C3AED" strokeWidth="1.6" opacity="0.85" />
      <line x1="32" y1="32" x2="49.3" y2="22" stroke="#3B82F6" strokeWidth="1.6" opacity="0.85" />
      <line x1="32" y1="32" x2="49.3" y2="42" stroke="#06B6D4" strokeWidth="1.6" opacity="0.85" />
      <line x1="32" y1="32" x2="32" y2="52" stroke="#06B6D4" strokeWidth="1.6" opacity="0.85" />
      <line x1="32" y1="32" x2="14.7" y2="42" stroke="#3B82F6" strokeWidth="1.6" opacity="0.85" />
      <line x1="32" y1="32" x2="14.7" y2="22" stroke="#7C3AED" strokeWidth="1.6" opacity="0.85" />

      <circle cx="32" cy="12" r="3.4" fill="#0B1224" stroke="#A78BFA" strokeWidth="2" />
      <circle cx="49.3" cy="22" r="3.4" fill="#0B1224" stroke="#60A5FA" strokeWidth="2" />
      <circle cx="49.3" cy="42" r="3.4" fill="#0B1224" stroke="#22D3EE" strokeWidth="2" />
      <circle cx="32" cy="52" r="3.4" fill="#0B1224" stroke="#22D3EE" strokeWidth="2" />
      <circle cx="14.7" cy="42" r="3.4" fill="#0B1224" stroke="#60A5FA" strokeWidth="2" />
      <circle cx="14.7" cy="22" r="3.4" fill="#0B1224" stroke="#A78BFA" strokeWidth="2" />

      <circle cx="32" cy="32" r="7.2" fill={`url(#${accentId})`} />
      <circle cx="32" cy="32" r="2.8" fill="#F8FAFC" />
    </svg>
  );
}
