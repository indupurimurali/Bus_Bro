import { useEffect, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { buildCommuteBriefingText } from '../shared/commuteBriefing.ts';
import type { AppLanguage } from '../shared/i18n.ts';
import type { BusStop, BusTelemetry, FeedMeta, ServiceAlert } from '../shared/types.ts';
import {
  isSpeechSynthesisSupported,
  speakTelugu,
  stopSpeech,
} from '../utils/teluguSpeech.ts';

interface CommuteBriefingButtonProps {
  lang: AppLanguage;
  buses: BusTelemetry[];
  stops: BusStop[];
  favouriteStopIds: string[];
  alerts: ServiceAlert[];
  feed: FeedMeta;
}

export function CommuteBriefingButton({
  lang,
  buses,
  stops,
  favouriteStopIds,
  alerts,
  feed,
}: CommuteBriefingButtonProps) {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const supported = isSpeechSynthesisSupported();

  useEffect(() => {
    return () => {
      stopSpeech();
    };
  }, []);

  if (!supported) return null;

  const handleToggle = () => {
    if (isSpeaking) {
      stopSpeech();
      setIsSpeaking(false);
      return;
    }

    const script = buildCommuteBriefingText({
      lang,
      buses,
      stops,
      favouriteStopIds,
      alerts,
      feed,
    });

    const started = speakTelugu(script, {
      lang: lang === 'te' ? 'te-IN' : 'en-IN',
      rate: lang === 'te' ? 0.94 : 1.0,
      onStart: () => setIsSpeaking(true),
      onEnd: () => setIsSpeaking(false),
      onError: () => setIsSpeaking(false),
    });

    if (started) setIsSpeaking(true);
  };

  return (
    <button
      type="button"
      onClick={handleToggle}
      aria-pressed={isSpeaking}
      aria-label={
        isSpeaking
          ? lang === 'te'
            ? 'వాయిస్ అప్‌డేట్ ఆపండి'
            : 'Stop briefing'
          : lang === 'te'
            ? 'వాయిస్ అప్‌డేట్ వినండి'
            : 'Voice briefing'
      }
      title={
        lang === 'te'
          ? 'ప్రస్తుత బస్సులు, ట్రాఫిక్ & అలర్ట్‌లు వినండి'
          : 'Listen to live Vizag commute briefing'
      }
      className={`min-h-[40px] px-3 py-2 inline-flex items-center gap-1.5 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
        isSpeaking
          ? 'bg-teal-600 text-white border-teal-600 hover:bg-teal-700'
          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#14181F] text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800'
      }`}
    >
      {isSpeaking ? (
        <>
          <VolumeX className="w-3.5 h-3.5 animate-pulse" />
          <span className="hidden sm:inline">{lang === 'te' ? 'ఆపండి' : 'Stop briefing'}</span>
        </>
      ) : (
        <>
          <Volume2 className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
          <span className="hidden sm:inline">{lang === 'te' ? 'వాయిస్ అప్‌డేట్' : 'Voice briefing'}</span>
        </>
      )}
    </button>
  );
}
