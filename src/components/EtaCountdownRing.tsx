import type { AppLanguage } from '../shared/i18n.ts';

interface EtaCountdownRingProps {
  etaSeconds: number;
  size?: number;
  maxMinutes?: number;
  lang?: AppLanguage;
}

/**
 * Compact SVG countdown ring indicating bus proximity on a 0–25 minute scale.
 * Emerald <= 3 min (with gentle glow halo), Teal <= 10 min, Amber > 10 min.
 */
export function EtaCountdownRing({
  etaSeconds,
  size = 34,
  maxMinutes = 25,
  lang = 'en',
}: EtaCountdownRingProps) {
  const isTe = lang === 'te';
  const mins = Math.max(0, Math.round(etaSeconds / 60));
  const strokeWidth = 3;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  // Closer bus = fuller ring
  const clampedFraction = 1 - Math.min(1, Math.max(0.06, mins / maxMinutes));
  const dashOffset = circumference * (1 - clampedFraction);

  const isSoon = etaSeconds <= 180;
  const strokeColor = isSoon
    ? '#10B981' // emerald
    : etaSeconds <= 600
      ? '#14B8A6' // teal
      : '#F59E0B'; // amber

  const isArrivingNow = etaSeconds < 45;
  const hours = Math.round(mins / 60);
  const label = isArrivingNow
    ? isTe
      ? 'ఇప్పుడే'
      : 'NOW'
    : mins >= 60
      ? isTe
        ? `${hours}గం`
        : `${hours}h`
      : isTe
        ? `${mins}ని`
        : `${mins}m`;
  const descriptiveLabel = isArrivingNow
    ? isTe
      ? `ఇప్పుడే వస్తోంది (${Math.max(0, Math.round(etaSeconds))} సెకన్లు)`
      : `Arriving now (${Math.max(0, Math.round(etaSeconds))}s)`
    : mins >= 60
      ? isTe
        ? `సుమారు ${hours} గంటల్లో వస్తోంది`
        : `Arriving in about ${hours} hour${hours === 1 ? '' : 's'}`
      : isTe
        ? `${mins} నిమిషాల్లో వస్తోంది`
        : `Arriving in ${mins} min`;

  return (
    <div
      role="img"
      aria-label={descriptiveLabel}
      title={descriptiveLabel}
      className={`relative inline-flex items-center justify-center shrink-0 rounded-full ${
        isArrivingNow
          ? 'animate-pulse ring-2 ring-emerald-400/50 shadow-[0_0_12px_rgba(16,185,129,0.45)]'
          : isSoon
            ? 'ring-2 ring-emerald-500/25 shadow-[0_0_8px_rgba(16,185,129,0.28)]'
            : ''
      }`}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="text-slate-200 dark:text-slate-700/80"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          style={{ transition: 'stroke-dashoffset 0.5s ease' }}
        />
      </svg>
      <span
        aria-hidden="true"
        className={`absolute font-mono font-bold tabular-nums leading-none ${
          isTe && isArrivingNow ? 'text-[7px]' : 'text-[9px]'
        } ${
          isArrivingNow || isSoon ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-900 dark:text-white'
        }`}
      >
        {label}
      </span>
    </div>
  );
}
