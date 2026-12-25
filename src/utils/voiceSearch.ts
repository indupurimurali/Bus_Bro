/**
 * Safe browser Speech Recognition (Web Speech API) helper for hands-free Telugu / English
 * stop and route voice search.
 */
interface SpeechRecognitionResultLike {
  transcript: string;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<ArrayLike<SpeechRecognitionResultLike>>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isVoiceSearchSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export interface VoiceSearchSession {
  stop: () => void;
}

export function startVoiceSearch(params: {
  lang: 'en' | 'te';
  onResult: (transcript: string) => void;
  onError?: (error: string) => void;
  onEnd?: () => void;
}): VoiceSearchSession | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    params.onError?.('unsupported');
    return null;
  }

  try {
    const recognition = new Ctor();
    recognition.lang = params.lang === 'te' ? 'te-IN' : 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.continuous = false;

    recognition.onresult = (event) => {
      const first = event.results?.[0]?.[0]?.transcript?.trim();
      if (first) {
        params.onResult(first);
      }
    };

    recognition.onerror = (event) => {
      params.onError?.(event.error || 'recognition_error');
    };

    recognition.onend = () => {
      params.onEnd?.();
    };

    recognition.start();

    return {
      stop: () => {
        try {
          recognition.stop();
        } catch {
          // Ignore stop errors
        }
      },
    };
  } catch {
    params.onError?.('start_failed');
    return null;
  }
}
