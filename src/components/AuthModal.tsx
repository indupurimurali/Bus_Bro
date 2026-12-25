import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, LogIn, ShieldCheck, X, Zap } from 'lucide-react';
import { directLogin, loginAccount, registerAccount } from '../services/busApiClient.ts';
import type { AppLanguage } from '../shared/i18n.ts';
import type { AuthUser, UserRole } from '../shared/types.ts';

interface AuthModalProps {
  isOpen: boolean;
  lang?: AppLanguage;
  onClose: () => void;
  initialSavedRouteIds?: string[];
  initialSavedStopIds?: string[];
  onAuthenticated: (user: AuthUser) => void;
}

function getPasswordStrength(pw: string): { level: 0 | 1 | 2 | 3; labelEn: string; labelTe: string; barClass: string } {
  if (!pw) return { level: 0, labelEn: '', labelTe: '', barClass: 'bg-slate-200 dark:bg-slate-700' };
  let score = 0;
  if (pw.length >= 6) score += 1;
  if (pw.length >= 10) score += 1;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score += 1;
  if (/\d/.test(pw) || /[^A-Za-z0-9]/.test(pw)) score += 1;
  if (score <= 1) return { level: 1, labelEn: 'Weak', labelTe: 'బలహీనం', barClass: 'bg-red-500' };
  if (score <= 2) return { level: 2, labelEn: 'Fair', labelTe: 'సాధారణం', barClass: 'bg-amber-500' };
  return { level: 3, labelEn: 'Strong', labelTe: 'బలంగా ఉంది', barClass: 'bg-emerald-500' };
}

export function AuthModal({
  isOpen,
  lang = 'en',
  onClose,
  initialSavedRouteIds = [],
  initialSavedStopIds = [],
  onAuthenticated,
}: AuthModalProps) {
  const isTe = lang === 'te';
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState(() => {
    if (typeof window === 'undefined') return '';
    try {
      return window.localStorage.getItem('busbro_last_email_v1') || '';
    } catch {
      return '';
    }
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const focusTimer = window.setTimeout(() => {
      if (mode === 'register') nameInputRef.current?.focus();
      else emailInputRef.current?.focus();
    }, 40);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, mode, onClose]);

  if (!isOpen) return null;

  const handleGoogleSignIn = async () => {
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const { signInWithGoogleAccount } = await import('../firebase.ts');
      const googleUser = await signInWithGoogleAccount(initialSavedRouteIds, initialSavedStopIds);
      onAuthenticated(googleUser);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : isTe ? 'Google సైన్-ఇన్ విఫలమైంది.' : 'Google Sign-In failed.';
      if (msg.includes('popup-closed-by-user') || msg.includes('cancelled-popup-request')) {
        setError(
          isTe
            ? 'Google సైన్-ఇన్ పూర్తయ్యే లోపు పాప్-అప్ మూసివేయబడింది. మళ్ళీ ప్రయత్నించండి లేదా డైరెక్ట్ లాగిన్ ఉపయోగించండి.'
            : 'Google Sign-In popup was closed before completing sign-in. Try again or use Direct Login.'
        );
      } else if (msg.includes('popup-blocked')) {
        setError(
          isTe
            ? 'Google సైన్-ఇన్ కోసం పాప్-అప్‌లను అనుమతించండి లేదా క్రింద ఉన్న డైరెక్ట్ లాగిన్ ఉపయోగించండి.'
            : 'Please allow popups for this site to complete Google Sign-In, or use Direct Login below.'
        );
      } else if (
        msg.includes('web-storage-unsupported') ||
        msg.includes('unauthorized-domain') ||
        msg.includes('Pending promise was never set')
      ) {
        setError(
          isTe
            ? 'ఈ ప్రివ్యూ బ్రౌజర్‌లో Google పాప్-అప్ పూర్తి కాలేదు. క్రింద డైరెక్ట్ లాగిన్ లేదా ఇమెయిల్ సైన్-ఇన్ ఉపయోగించండి.'
            : 'Google Sign-In popup could not complete in this preview browser. You can use Direct Login or Email Sign-In below.'
        );
      } else {
        setError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDirectLogin = async (directRole: UserRole) => {
    setError(null);
    setSubmitting(true);
    try {
      const res = await directLogin(directRole);
      onAuthenticated({ ...res.user, provider: 'direct' });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : isTe ? 'డైరెక్ట్ సైన్-ఇన్ విఫలమైంది.' : 'Direct sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const cleanEmail = email.trim().toLowerCase();
      if (mode === 'login') {
        const res = await loginAccount(cleanEmail, password);
        onAuthenticated({ ...res.user, provider: 'email' });
      } else {
        const res = await registerAccount({ name, email: cleanEmail, password, role: 'commuter' });
        onAuthenticated({ ...res.user, provider: 'email' });
      }
      try {
        if (cleanEmail) window.localStorage.setItem('busbro_last_email_v1', cleanEmail);
      } catch {
        // Ignore storage errors
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : isTe ? 'సైన్-ఇన్ విఫలమైంది.' : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const pwStrength = getPasswordStrength(password);

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white dark:bg-[#14181F] border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col text-slate-900 dark:text-slate-100"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div>
            <h2 id="auth-modal-title" className="font-display text-lg font-bold text-slate-950 dark:text-white">
              {isTe ? 'BUS_BRO లో సైన్ ఇన్ చేయండి' : 'Sign in to BUS_BRO'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {isTe
                ? 'రూట్లు, స్టాప్ అలర్ట్లు, ప్రయాణాలు మరియు సెర్చ్ హిస్టరీ సేవ్ చేసుకోండి'
                : 'Save routes, stop alerts, daily commutes, and search history'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isTe ? 'లాగిన్ విండో మూసివేయండి' : 'Close authentication modal'}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 overflow-y-auto busbro-scroll">
          {error && (
            <div
              role="alert"
              className="flex items-start justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:text-red-200 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-xl"
            >
              <span className="flex-1 min-w-0">{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                aria-label={isTe ? 'లోపం సందేశాన్ని మూసివేయండి' : 'Dismiss error'}
                className="p-0.5 -m-0.5 text-red-600 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/50 rounded-md cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Primary: Google Sign-In */}
          <div className="space-y-2.5">
            <button
              type="button"
              disabled={submitting}
              onClick={handleGoogleSignIn}
              className="w-full h-11 px-4 flex items-center justify-center gap-2.5 text-sm font-semibold text-slate-900 dark:text-white bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 rounded-xl shadow-xs transition-colors disabled:opacity-60 cursor-pointer"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="w-4 h-4 shrink-0">
                <path
                  fill="#4285F4"
                  d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.07 7.93-2.9l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.3a7.21 7.21 0 0 1 0-4.6V6.6H1.28a12 12 0 0 0 0 10.8l4-3.1z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.6l4 3.1c.95-2.84 3.6-4.95 6.72-4.95z"
                />
              </svg>
              {isTe ? 'Google తో కొనసాగండి' : 'Continue with Google'}
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleDirectLogin('commuter')}
                className="min-h-[42px] px-3 flex items-center justify-center gap-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5 shrink-0" />
                {isTe ? 'డైరెక్ట్ లాగిన్' : 'Direct Login'}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleDirectLogin('dispatcher')}
                className="min-h-[42px] px-3 flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-slate-600 dark:text-slate-300" />
                {isTe ? 'డిస్పాచర్ లాగిన్' : 'Direct Dispatcher'}
              </button>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
              {isTe
                ? 'Google సైన్-ఇన్ మీ సెర్చ్ హిస్టరీ మరియు సేవ్ చేసిన రూట్లను అన్ని పరికరాల్లో సింక్ చేస్తుంది.'
                : 'Google Sign-In syncs your search history and saved routes across devices.'}
            </p>
          </div>

          <div className="relative flex items-center">
            <div className="flex-1 border-t border-slate-200 dark:border-slate-800" />
            <span className="px-3 text-[11px] font-medium text-slate-400">
              {isTe ? 'లేదా ఇమెయిల్ & పాస్‌వర్డ్ ఉపయోగించండి' : 'or use email & password'}
            </span>
            <div className="flex-1 border-t border-slate-200 dark:border-slate-800" />
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`min-h-[36px] text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                mode === 'login'
                  ? 'bg-white dark:bg-[#14181F] text-slate-950 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {isTe ? 'ఇమెయిల్ సైన్ ఇన్' : 'Email Sign In'}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
              }}
              className={`min-h-[36px] text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                mode === 'register'
                  ? 'bg-white dark:bg-[#14181F] text-slate-950 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {isTe ? 'కొత్త ఖాతా' : 'Create Account'}
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {mode === 'register' && (
              <div>
                <label
                  htmlFor="auth-name"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                >
                  {isTe ? 'పూర్తి పేరు' : 'Full Name'}
                </label>
                <input
                  ref={nameInputRef}
                  id="auth-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={isTe ? 'శ్రీనివాస్ రావు' : 'Srinivas Rao'}
                  className="w-full h-10 px-3 text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-red-500"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                {isTe ? 'ఇమెయిల్ చిరునామా' : 'Email Address'}
              </label>
              <input
                ref={emailInputRef}
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full h-10 px-3 text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-red-500"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="auth-password"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  {isTe ? 'పాస్‌వర్డ్' : 'Password'}
                </label>
                {mode === 'register' && pwStrength.level > 0 && (
                  <span
                    className={`text-[10px] font-semibold ${
                      pwStrength.level === 1
                        ? 'text-red-500'
                        : pwStrength.level === 2
                          ? 'text-amber-500'
                          : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {isTe ? pwStrength.labelTe : pwStrength.labelEn}
                  </span>
                )}
              </div>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={isTe ? 'కనీసం 8 అక్షరాలు' : 'At least 8 characters'}
                  className="w-full h-10 pl-3 pr-10 text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500 focus:border-red-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={
                    showPassword
                      ? isTe
                        ? 'పాస్‌వర్డ్ దాచు'
                        : 'Hide password'
                      : isTe
                        ? 'పాస్‌వర్డ్ చూపు'
                        : 'Show password'
                  }
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {mode === 'register' && password.length > 0 && (
                <div className="mt-1.5 grid grid-cols-3 gap-1" aria-hidden="true">
                  {[1, 2, 3].map((step) => (
                    <span
                      key={step}
                      className={`h-1 rounded-full transition-colors ${
                        pwStrength.level >= step
                          ? pwStrength.barClass
                          : 'bg-slate-200 dark:bg-slate-800'
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>

            {mode === 'register' && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isTe
                  ? 'కొత్త ఖాతాలు ప్రయాణికుడి (Commuter) పాత్రతో సృష్టించబడతాయి.'
                  : 'New accounts are created with the Commuter role. Use Direct Dispatcher above for dispatch demos.'}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full min-h-[44px] px-4 inline-flex items-center justify-center gap-1.5 text-sm font-semibold text-white bg-slate-900 dark:bg-red-600 hover:bg-slate-800 dark:hover:bg-red-700 disabled:opacity-60 rounded-xl transition-colors cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              {submitting
                ? isTe
                  ? 'సైన్ ఇన్ అవుతోంది...'
                  : 'Signing in...'
                : mode === 'login'
                  ? isTe
                    ? 'ఇమెయిల్‌తో సైన్ ఇన్'
                    : 'Sign In with Email'
                  : isTe
                    ? 'ఖాతా సృష్టించండి'
                    : 'Create Account'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
