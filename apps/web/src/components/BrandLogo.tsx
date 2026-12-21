import { useId } from 'react';

/**
 * TestMind official brand mark (final, 2026-12-21):
 * solid gradient shield + bold white "T" whose right arm folds into a checkmark.
 * Vector geometry traced from the approved 2048px master artwork.
 */
const SHIELD_PATH =
  'M252.07 16L205.27 21.99L152.1 33.22L62.61 56.44L56.62 58.68L47.26 64.67L38.65 74.78L34.53 84.89L33.04 92.38L33.04 199.46L35.66 233.91L39.03 255.25L43.52 275.84L51.38 302.8L58.87 322.65L70.85 347.73L86.2 373.19L99.31 391.16L114.28 408.76L139 433.1L157.72 448.45L178.31 463.05L206.39 479.53L229.98 490.38L245.7 495.25L260.31 496L277.15 492.26L309.73 477.28L338.18 460.06L362.9 441.71L377.87 428.61L409.32 395.28L426.55 372.07L440.4 349.23L452.01 325.64L462.12 299.06L468.85 275.84L474.85 246.27L477.47 225.67L479.34 193.85L479.34 99.49L478.22 86.76L473.72 75.53L464.36 64.67L451.63 57.19L384.99 39.21L321.34 24.61L285.39 18.25Z';
const CHECK_T_PATH =
  'M416.06 132.44L348.67 179.62L345.67 178.12L319.84 149.29L145.73 149.29L142.37 150.79L139.37 154.16L138.25 157.53L138.25 200.59L139.74 204.71L141.99 207.33L145.36 208.82L225.11 208.82L225.11 264.61L225.11 373.19L225.86 375.81L229.23 379.93L232.6 381.43L280.9 381.05L285.39 377.68L287.26 373.57L287.26 208.82L361.4 208.82L407.83 145.17Z';

export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const gradId = `tm-brand-shield-${uid}`;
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
          x1="120"
          y1="24"
          x2="404"
          y2="492"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#0A30EE" />
          <stop offset="0.55" stopColor="#1B4CF5" />
          <stop offset="1" stopColor="#2F72F8" />
        </linearGradient>
      </defs>
      <path d={SHIELD_PATH} fill={`url(#${gradId})`} />
      <path d={CHECK_T_PATH} fill="#FFFFFF" />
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
