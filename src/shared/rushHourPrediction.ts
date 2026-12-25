export type VizagTrafficPeriod = 'morning_rush' | 'midday' | 'evening_rush' | 'night';

export type ConfidenceTier = 'high' | 'medium' | 'low';

export interface TrafficPeriodInfo {
  period: VizagTrafficPeriod;
  factor: number;
  isWeekend: boolean;
  labelEn: string;
  labelTe: string;
}

export interface ArrivalPrediction {
  baseMin: number;
  lowMin: number;
  highMin: number;
  addedDelayMin: number;
  confidencePct: number;
  tier: ConfidenceTier;
  traffic: TrafficPeriodInfo;
  summaryEn: string;
  summaryTe: string;
}

export interface ArrivalPredictionInput {
  etaSeconds: number;
  isLive: boolean;
  isStale?: boolean;
  speedKmh?: number | null;
  delayMinutes?: number;
  fixAgeSec?: number | null;
  nowMs?: number;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Classifies Visakhapatnam's typical corridor traffic period using IST (UTC+5:30).
 */
export function getVizagTrafficPeriod(nowMs: number = Date.now()): TrafficPeriodInfo {
  const istDate = new Date(nowMs + IST_OFFSET_MS);
  const hourFloat = istDate.getUTCHours() + istDate.getUTCMinutes() / 60;
  const day = istDate.getUTCDay(); // 0 = Sun, 6 = Sat
  const isWeekend = day === 0 || day === 6;

  if (hourFloat >= 7.5 && hourFloat < 10.5) {
    return {
      period: 'morning_rush',
      factor: isWeekend ? 1.12 : 1.24,
      isWeekend,
      labelEn: isWeekend ? 'Moderate morning' : 'Morning rush',
      labelTe: isWeekend ? 'సాధారణ ఉదయం' : 'ఉదయం రద్దీ',
    };
  }
  if (hourFloat >= 16.5 && hourFloat < 20.5) {
    return {
      period: 'evening_rush',
      factor: isWeekend ? 1.15 : 1.28,
      isWeekend,
      labelEn: isWeekend ? 'Busy evening' : 'Evening rush',
      labelTe: isWeekend ? 'రద్దీ సాయంత్రం' : 'సాయంత్రం రద్దీ',
    };
  }
  if (hourFloat >= 10.5 && hourFloat < 16.5) {
    return {
      period: 'midday',
      factor: 1.06,
      isWeekend,
      labelEn: 'Normal traffic',
      labelTe: 'సాధారణ ట్రాఫిక్',
    };
  }
  return {
    period: 'night',
    factor: 0.94,
    isWeekend,
    labelEn: 'Light traffic',
    labelTe: 'తక్కువ ట్రాఫిక్',
  };
}

/**
 * Computes a realistic arrival window and ETA confidence percentage for a Vizag APSRTC bus,
 * combining GPS freshness, live speed/delay telemetry, and IST rush-hour congestion.
 */
export function predictArrivalConfidence(input: ArrivalPredictionInput): ArrivalPrediction {
  const traffic = getVizagTrafficPeriod(input.nowMs);
  const safeEtaSec = Math.max(0, Number.isFinite(input.etaSeconds) ? input.etaSeconds : 0);
  const baseMin = Math.max(0, Math.round(safeEtaSec / 60));
  const delayMin = Math.max(0, input.delayMinutes ?? 0);

  let confidence = input.isLive ? 89 : 63;
  if (input.isStale) {
    confidence -= 24;
  }
  if (input.fixAgeSec !== null && input.fixAgeSec !== undefined) {
    if (input.fixAgeSec > 300) confidence -= 20;
    else if (input.fixAgeSec > 120) confidence -= 10;
    else if (input.fixAgeSec <= 30 && input.isLive) confidence += 4;
  }
  if (traffic.period === 'morning_rush' || traffic.period === 'evening_rush') {
    confidence -= traffic.isWeekend ? 4 : 8;
  }
  if (typeof input.speedKmh === 'number' && input.speedKmh >= 0 && input.speedKmh < 8 && baseMin >= 3) {
    confidence -= 7;
  }
  if (delayMin >= 10) confidence -= 12;
  else if (delayMin >= 5) confidence -= 6;

  const confidencePct = Math.max(25, Math.min(96, Math.round(confidence)));
  const tier: ConfidenceTier =
    confidencePct >= 75 ? 'high' : confidencePct >= 52 ? 'medium' : 'low';

  const congestionMultiplier =
    typeof input.speedKmh === 'number' && input.speedKmh > 0 && input.speedKmh < 10
      ? 1.15
      : 1;
  const projectedMin = baseMin * traffic.factor * congestionMultiplier;
  const addedDelayMin =
    baseMin <= 1 ? 0 : Math.max(0, Math.round(projectedMin - baseMin));

  const earlyPad = input.isLive && !input.isStale ? 1 : 2;
  const latePad = Math.max(
    earlyPad,
    addedDelayMin + (input.isLive && !input.isStale ? 1 : 3)
  );
  const lowMin = Math.max(0, baseMin - earlyPad);
  const highMin = Math.max(lowMin + 1, baseMin + latePad);

  const summaryEn =
    addedDelayMin > 0
      ? `${traffic.labelEn} · +${addedDelayMin}m buffer`
      : `${traffic.labelEn} · steady ETA`;
  const summaryTe =
    addedDelayMin > 0
      ? `${traffic.labelTe} · +${addedDelayMin}ని బఫర్`
      : `${traffic.labelTe} · స్థిర ETA`;

  return {
    baseMin,
    lowMin,
    highMin,
    addedDelayMin,
    confidencePct,
    tier,
    traffic,
    summaryEn,
    summaryTe,
  };
}
