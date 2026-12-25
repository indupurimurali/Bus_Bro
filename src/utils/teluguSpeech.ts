import type { BusTelemetry, StopArrivalEntry } from '../shared/types.ts';

export interface SpeakOptions {
  /** Override BCP-47 language tag. Defaults to 'te-IN'. */
  lang?: string;
  /** Speech rate (0.5 - 1.5). Defaults to 0.94 for clearer Telugu pronunciation. */
  rate?: number;
  /** Speech pitch (0.5 - 1.5). Defaults to 1.0. */
  pitch?: number;
  /** Cancel any in-flight utterance before speaking. Defaults to true. */
  cancelPrevious?: boolean;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (reason: string) => void;
}

export interface TeluguVoiceStatus {
  supported: boolean;
  hasTeluguVoice: boolean;
  voiceName: string | null;
}

export interface VoicePreferences {
  rate: number;
  preferredVoiceURI: string | null;
  autoSpeakOnStopOpen: boolean;
}

const VOICE_PREFS_KEY = 'busbro_voice_prefs_v1';

const DEFAULT_VOICE_PREFS: VoicePreferences = {
  rate: 0.94,
  preferredVoiceURI: null,
  autoSpeakOnStopOpen: false,
};

export function loadVoicePreferences(): VoicePreferences {
  if (typeof window === 'undefined') return DEFAULT_VOICE_PREFS;
  try {
    const raw = window.localStorage.getItem(VOICE_PREFS_KEY);
    if (!raw) return DEFAULT_VOICE_PREFS;
    const parsed = JSON.parse(raw) as Partial<VoicePreferences>;
    const rate =
      typeof parsed.rate === 'number' && parsed.rate >= 0.65 && parsed.rate <= 1.4
        ? parsed.rate
        : DEFAULT_VOICE_PREFS.rate;
    return {
      rate,
      preferredVoiceURI:
        typeof parsed.preferredVoiceURI === 'string' && parsed.preferredVoiceURI.trim()
          ? parsed.preferredVoiceURI
          : null,
      autoSpeakOnStopOpen: Boolean(parsed.autoSpeakOnStopOpen),
    };
  } catch {
    return DEFAULT_VOICE_PREFS;
  }
}

export function saveVoicePreferences(next: VoicePreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_PREFS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

let cachedVoices: SpeechSynthesisVoice[] = [];
let listenerAttached = false;

function refreshVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return [];
  }
  try {
    const list = window.speechSynthesis.getVoices();
    if (list.length > 0) {
      cachedVoices = list;
    }
    if (!listenerAttached && typeof window.speechSynthesis.addEventListener === 'function') {
      listenerAttached = true;
      window.speechSynthesis.addEventListener('voiceschanged', () => {
        try {
          const updated = window.speechSynthesis.getVoices();
          if (updated.length > 0) {
            cachedVoices = updated;
          }
        } catch {
          // Ignore browser voice list errors
        }
      });
    }
  } catch {
    // Ignore unsupported speechSynthesis calls
  }
  return cachedVoices;
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  );
}

/**
 * Finds the best available Telugu voice on the device (preferring te-IN, then any te-* voice).
 */
export function selectTeluguVoice(): SpeechSynthesisVoice | null {
  const voices = refreshVoices();
  if (voices.length === 0) return null;

  const exactTeIn = voices.find((v) => v.lang.toLowerCase() === 'te-in');
  if (exactTeIn) return exactTeIn;

  const anyTe = voices.find(
    (v) =>
      v.lang.toLowerCase().startsWith('te') ||
      v.name.toLowerCase().includes('telugu')
  );
  if (anyTe) return anyTe;

  return null;
}

export function getAvailableVoices(): SpeechSynthesisVoice[] {
  const all = refreshVoices();
  const te = all.filter(
    (v) => v.lang.toLowerCase().startsWith('te') || v.name.toLowerCase().includes('telugu')
  );
  const enIn = all.filter(
    (v) =>
      !te.includes(v) &&
      (v.lang.toLowerCase() === 'en-in' || v.lang.toLowerCase().startsWith('hi'))
  );
  const seenUri = new Set<string>();
  const seenLabel = new Set<string>();
  const unique: SpeechSynthesisVoice[] = [];
  for (const voice of [...te, ...enIn]) {
    const uriKey = (voice.voiceURI || '').trim();
    const labelKey = `${(voice.name || '').trim().toLowerCase()}::${(voice.lang || '').trim().toLowerCase()}`;
    if ((uriKey && seenUri.has(uriKey)) || seenLabel.has(labelKey)) continue;
    if (uriKey) seenUri.add(uriKey);
    seenLabel.add(labelKey);
    unique.push(voice);
  }
  return unique;
}

export function getTeluguVoiceStatus(): TeluguVoiceStatus {
  if (!isSpeechSynthesisSupported()) {
    return { supported: false, hasTeluguVoice: false, voiceName: null };
  }
  const voice = selectTeluguVoice();
  return {
    supported: true,
    hasTeluguVoice: voice !== null,
    voiceName: voice?.name ?? null,
  };
}

export function stopSpeech(): void {
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore cancel errors
  }
}

/**
 * Speaks Telugu text using the browser Web Speech Synthesis API.
 * Automatically picks a te-IN / Telugu voice when installed on the device,
 * and falls back gracefully with lang='te-IN' otherwise.
 * Returns true if speech was queued, false if unavailable.
 */
export function speakTelugu(text: string, options: SpeakOptions = {}): boolean {
  const trimmed = text.trim();
  if (!trimmed || !isSpeechSynthesisSupported()) {
    options.onError?.('unsupported');
    return false;
  }

  try {
    if (options.cancelPrevious !== false) {
      window.speechSynthesis.cancel();
    }

    const savedPrefs = loadVoicePreferences();
    const utterance = new window.SpeechSynthesisUtterance(trimmed);
    const preferredLang = options.lang ?? 'te-IN';
    utterance.lang = preferredLang;
    utterance.rate = options.rate ?? savedPrefs.rate ?? 0.94;
    utterance.pitch = options.pitch ?? 1.0;

    const allVoices = refreshVoices();
    const userVoice =
      savedPrefs.preferredVoiceURI && preferredLang.toLowerCase().startsWith('te')
        ? allVoices.find((v) => v.voiceURI === savedPrefs.preferredVoiceURI)
        : undefined;

    if (userVoice) {
      utterance.voice = userVoice;
      utterance.lang = userVoice.lang || preferredLang;
    } else if (preferredLang.toLowerCase().startsWith('te')) {
      const teVoice = selectTeluguVoice();
      if (teVoice) {
        utterance.voice = teVoice;
        utterance.lang = teVoice.lang || 'te-IN';
      }
    } else {
      const matched = allVoices.find(
        (v) => v.lang.toLowerCase() === preferredLang.toLowerCase()
      );
      if (matched) {
        utterance.voice = matched;
      }
    }

    utterance.onstart = () => options.onStart?.();
    utterance.onend = () => options.onEnd?.();
    utterance.onerror = (ev) => options.onError?.(ev.error || 'speech_error');

    // Chrome/Android occasionally pauses the synthesis queue after idle periods
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
    }
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    options.onError?.('speech_exception');
    return false;
  }
}

/**
 * Formats an ETA duration in seconds into natural Telugu speech.
 */
export function formatTeluguEtaPhrase(etaSeconds: number): string {
  const safeSec = Math.max(0, Math.round(etaSeconds));
  if (safeSec < 45) {
    return 'ఇప్పుడే రాబోతోంది';
  }
  const totalMins = Math.max(1, Math.round(safeSec / 60));
  if (totalMins === 1) {
    return 'ఒక నిమిషంలో రాబోతోంది';
  }
  if (totalMins < 60) {
    return `${totalMins} నిమిషాల్లో రాబోతోంది`;
  }
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (mins === 0) {
    return hours === 1
      ? 'ఒక గంటలో రాబోతోంది'
      : `${hours} గంటల్లో రాబోతోంది`;
  }
  const hourWord = hours === 1 ? 'ఒక గంట' : `${hours} గంటల`;
  return `${hourWord} ${mins} నిమిషాల్లో రాబోతోంది`;
}

export function buildSingleArrivalTeluguText(params: {
  routeCode: string;
  stopName?: string | null;
  destination?: string | null;
  etaSeconds: number;
  isLive?: boolean;
  distanceMeters?: number | null;
}): string {
  const route = params.routeCode.trim();
  const dest = params.destination?.trim();
  const stop = params.stopName?.trim();
  const etaPhrase = formatTeluguEtaPhrase(params.etaSeconds);
  const sourceNote =
    params.isLive === false
      ? ' (షెడ్యూల్ సమయం)'
      : params.isLive === true
        ? ' (లైవ్)'
        : '';

  const parts: string[] = [];
  if (dest) {
    parts.push(`రూట్ ${route}, ${dest} వైపు`);
  } else {
    parts.push(`రూట్ ${route} బస్సు`);
  }

  if (stop) {
    parts.push(`${stop} స్టాప్‌కు`);
  }

  parts.push(`${etaPhrase}${sourceNote}.`);

  if (params.distanceMeters && params.distanceMeters > 0) {
    const dist =
      params.distanceMeters >= 1000
        ? `${(params.distanceMeters / 1000).toFixed(1)} కిలోమీటర్ల`
        : `${Math.max(50, Math.round(params.distanceMeters / 10) * 10)} మీటర్ల`;
    parts.push(`దూరం సుమారు ${dist}.`);
  }

  return parts.join(' ');
}

export function buildStopArrivalsTeluguText(
  stopName: string,
  arrivals: StopArrivalEntry[]
): string {
  if (arrivals.length === 0) {
    return `${stopName} స్టాప్‌కు ప్రస్తుతం తదుపరి బస్సుల సమాచారం అందుబాటులో లేదు.`;
  }

  const lines = arrivals.slice(0, 3).map((entry) =>
    buildSingleArrivalTeluguText({
      routeCode: entry.routeCode,
      destination: entry.destination || entry.routeName,
      etaSeconds: entry.etaSeconds,
      isLive: entry.isLive,
    })
  );

  return `${stopName} స్టాప్‌లో తదుపరి బస్సుల వివరాలు. ${lines.join(' ')}`;
}

export function buildBusUpcomingTeluguText(bus: BusTelemetry): string {
  if (bus.upcomingStops.length === 0) {
    return `రూట్ ${bus.routeCode} బస్సు ప్రస్తుతం లైవ్‌లో ఉంది, కానీ తదుపరి స్టాప్ సమయాలు అందుబాటులో లేవు.`;
  }

  const stopPhrases = bus.upcomingStops
    .slice(0, 3)
    .map(
      (s) =>
        `${s.stopName} స్టాప్‌కు ${formatTeluguEtaPhrase(s.etaSeconds)}.`
    )
    .join(' ');

  return `రూట్ ${bus.routeCode} బస్సు, ${bus.destination || bus.routeName} వైపు. ${stopPhrases}`;
}

export function buildTeluguNavTurnText(params: {
  nextStopName: string;
  distMeters: number;
  cardinal: 'north' | 'east' | 'south' | 'west';
  thenTurn: 'left' | 'right' | 'straight';
  isNear: boolean;
}): string {
  const cardinalTe: Record<'north' | 'east' | 'south' | 'west', string> = {
    north: 'ఉత్తరం',
    east: 'తూర్పు',
    south: 'దక్షిణం',
    west: 'పడమర',
  };
  const turnTe =
    params.thenTurn === 'left'
      ? 'ఆపై ఎడమవైపు తిరగండి'
      : params.thenTurn === 'right'
        ? 'ఆపై కుడివైపు తిరగండి'
        : 'ఆపై నేరుగా కొనసాగండి';
  const distTe =
    params.distMeters >= 1000
      ? `${(params.distMeters / 1000).toFixed(1)} కిలోమీటర్లలో`
      : `${Math.max(10, Math.round(params.distMeters / 10) * 10)} మీటర్లలో`;

  if (params.isNear) {
    return `${distTe} ${params.nextStopName} స్టాప్ రాబోతోంది. ${turnTe}.`;
  }
  return `${cardinalTe[params.cardinal]} వైపు ${distTe} ${params.nextStopName} స్టాప్. ${turnTe}.`;
}

// Eagerly prime voices list on load in browsers that populate it synchronously.
if (typeof window !== 'undefined') {
  refreshVoices();
}
