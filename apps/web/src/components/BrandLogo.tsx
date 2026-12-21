import { useId } from 'react';

export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const gradId = `tm-brand-grad-${uid}`;
  const maskId = `tm-brand-mask-${uid}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient
          id={gradId}
          x1="60"
          y1="76"
          x2="452"
          y2="446"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#38A6FF" />
          <stop offset="0.52" stopColor="#4C6BFF" />
          <stop offset="1" stopColor="#8B5CF6" />
        </linearGradient>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
          <rect width="512" height="512" fill="#fff" />
          <path
            d="M256 198Q268.3 243.7 314 256Q268.3 268.3 256 314Q243.7 268.3 198 256Q243.7 243.7 256 198Z"
            fill="#000"
          />
        </mask>
      </defs>
      <g fill={`url(#${gradId})`} mask={`url(#${maskId})`}>
        <rect x="60" y="76" width="392" height="100" rx="44" />
        <path d="M151 160H361V270C361 350 320 404 256 446C192 404 151 350 151 270Z" />
      </g>
    </svg>
  );
}

export function BrandLockup({
  collapsed = false,
  size = 32,
  subtitle = 'AI TEST PLATFORM',
  className,
}: {
  collapsed?: boolean;
  size?: number;
  subtitle?: string;
  className?: string;
}) {
  return (
    <span className={['tm-brand-lockup', className].filter(Boolean).join(' ')}>
      <span className="tm-brand-mark">
        <BrandMark size={size} />
      </span>
      {!collapsed && (
        <span className="tm-brand-text">
          <span className="tm-brand-name">TestMind</span>
          <span className="tm-brand-sub">{subtitle}</span>
        </span>
      )}
    </span>
  );
}
