import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import {
  formatLockoutCountdown,
  getLoginRateLimitState,
  mapFirebaseAuthError,
  MAX_FAILED_LOGIN_ATTEMPTS,
  recordFailedLoginAttempt,
  sendAdminPasswordReset,
  signInAdminWithEmail,
  type LoginRateLimitState,
} from '../lib/firebaseAdminAuth';
import type { AdminSession, PageRoute } from '../types';

interface AdminLoginPageProps {
  cafeName: string;
  logoUrl: string;
  authChecking?: boolean;
  authNotice?: string;
  onLoginSuccess: (session: AdminSession) => void;
  onNavigate: (page: PageRoute) => void;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function AdminLoginPage({
  cafeName,
  logoUrl,
  authChecking = false,
  authNotice = '',
  onLoginSuccess,
  onNavigate,
}: AdminLoginPageProps) {
  const [mode, setMode] = useState<'login' | 'reset'>('login');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [infoMessage, setInfoMessage] = useState('');

  const [rateLimit, setRateLimit] = useState<LoginRateLimitState>(() => getLoginRateLimitState());

  // Tick every second while locked out so countdown updates smoothly and unlocks automatically
  useEffect(() => {
    if (!rateLimit.isLocked) return;
    const id = window.setInterval(() => {
      setRateLimit(getLoginRateLimitState());
    }, 1000);
    return () => window.clearInterval(id);
  }, [rateLimit.isLocked]);

  const handleLoginSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setInfoMessage('');

    const currentLimit = getLoginRateLimitState();
    setRateLimit(currentLimit);
    if (currentLimit.isLocked) {
      setError(
        `Login temporarily locked after ${MAX_FAILED_LOGIN_ATTEMPTS} failed attempts. Please wait ${formatLockoutCountdown(currentLimit.remainingMs)}.`,
      );
      return;
    }

    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setError('Please enter a valid admin email address.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      const session = await signInAdminWithEmail(trimmedEmail, password);
      setRateLimit(getLoginRateLimitState());
      setPassword('');
      onLoginSuccess(session);
    } catch (err) {
      const mapped = mapFirebaseAuthError(err);
      if (mapped.countsAsFailedAttempt) {
        const nextLimit = recordFailedLoginAttempt();
        setRateLimit(nextLimit);
        if (nextLimit.isLocked) {
          setError(
            `Too many failed attempts (${MAX_FAILED_LOGIN_ATTEMPTS}/${MAX_FAILED_LOGIN_ATTEMPTS}). Sign-in is locked for 5 minutes (${formatLockoutCountdown(nextLimit.remainingMs)}).`,
          );
        } else {
          setError(
            `${mapped.message} (${nextLimit.attemptsRemaining} ${
              nextLimit.attemptsRemaining === 1 ? 'attempt' : 'attempts'
            } remaining before a 5-minute lock.)`,
          );
        }
      } else {
        setError(mapped.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasswordResetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setInfoMessage('');

    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setError('Please enter the valid email address linked to your Admin account.');
      return;
    }

    setSubmitting(true);
    try {
      await sendAdminPasswordReset(trimmedEmail);
      setInfoMessage(
        `Password reset email sent to ${trimmedEmail}. Please check your inbox (and spam folder) to set a new password.`,
      );
    } catch (err) {
      const mapped = mapFirebaseAuthError(err);
      setError(mapped.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[75vh] flex items-center justify-center px-4 py-14">
      <div className="w-full max-w-md bg-white rounded-2xl border border-[#711B2B]/15 shadow-lg overflow-hidden">
        <div className="bg-[#4B101C] text-white px-7 py-6 text-center space-y-2">
          {logoUrl ? (
            <img
              src={logoUrl}
              alt={cafeName}
              className="w-12 h-12 rounded-xl object-cover mx-auto border border-[#C7A36A]/40"
            />
          ) : (
            <div className="w-12 h-12 rounded-xl bg-[#711B2B] border border-[#C7A36A]/40 mx-auto flex items-center justify-center">
              <ShieldCheck className="w-6 h-6 text-[#C7A36A]" />
            </div>
          )}
          <h1 className="font-display text-2xl font-bold">{cafeName} Admin</h1>
          <p className="text-xs text-[#FFF5E9]/80">
            {mode === 'reset'
              ? 'Reset Cafe Owner Password via Firebase Email'
              : 'Secure Owner Portal · Firebase Email & Password Sign-In'}
          </p>
        </div>

        <div className="p-7 space-y-5">
          {authChecking ? (
            <div className="py-8 text-center space-y-2">
              <div className="w-8 h-8 border-2 border-[#711B2B]/25 border-t-[#711B2B] rounded-full animate-spin mx-auto" />
              <p className="text-sm text-[#292323]/70">Verifying admin authentication...</p>
            </div>
          ) : mode === 'reset' ? (
            <form onSubmit={handlePasswordResetSubmit} className="space-y-4">
              <div className="rounded-lg bg-[#FFF5E9] border border-[#C7A36A]/45 px-4 py-3 text-xs text-[#4B101C]">
                Enter your registered Firebase admin email address and we will send a secure
                password reset link right away.
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs sm:text-sm text-red-900 flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {infoMessage && (
                <div
                  role="status"
                  className="rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs sm:text-sm text-emerald-900 flex items-start gap-2"
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  <span>{infoMessage}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="admin-reset-email"
                  className="block text-xs font-semibold text-[#292323]/85 mb-1.5"
                >
                  Admin Email Address *
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#711B2B]/55 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="admin-reset-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="owner@joyscafe.com"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm focus:outline-none focus:border-[#711B2B]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 py-3 rounded-lg bg-[#711B2B] text-white text-sm font-semibold hover:bg-[#4B101C] disabled:opacity-60 transition-colors cursor-pointer"
              >
                <Mail className="w-4 h-4" />
                {submitting ? 'Sending Reset Link...' : 'Send Password Reset Email'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError('');
                  setInfoMessage('');
                }}
                className="w-full py-2 text-xs font-semibold text-[#711B2B] hover:underline cursor-pointer"
              >
                Back to Admin Sign In
              </button>
            </form>
          ) : (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              {authNotice && !error && (
                <div className="rounded-lg bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-950">
                  {authNotice}
                </div>
              )}

              {rateLimit.isLocked && (
                <div
                  role="alert"
                  className="rounded-xl bg-amber-50 border border-amber-300 px-4 py-3.5 text-amber-950 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-amber-900">
                      <Lock className="w-4 h-4 text-amber-700" />
                      Login Temporarily Locked
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono-num text-sm font-bold text-[#711B2B] bg-white px-2.5 py-0.5 rounded-md border border-amber-200">
                      <Clock className="w-3.5 h-3.5" />
                      {formatLockoutCountdown(rateLimit.remainingMs)}
                    </span>
                  </div>
                  <p className="text-xs text-amber-900/85">
                    3 consecutive failed sign-in attempts were detected. Wait for the countdown to
                    finish, or reset your password via email.
                  </p>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs sm:text-sm text-red-900 flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {infoMessage && (
                <div
                  role="status"
                  className="rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs sm:text-sm text-emerald-900 flex items-start gap-2"
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  <span>{infoMessage}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="admin-email"
                  className="block text-xs font-semibold text-[#292323]/85 mb-1.5"
                >
                  Admin Email *
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#711B2B]/55 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="admin-email"
                    type="email"
                    required
                    autoComplete="email"
                    disabled={submitting || rateLimit.isLocked}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Enter your admin email"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm focus:outline-none focus:border-[#711B2B] disabled:bg-neutral-100 disabled:text-neutral-500"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="admin-password"
                    className="block text-xs font-semibold text-[#292323]/85"
                  >
                    Password *
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('reset');
                      setError('');
                      setInfoMessage('');
                    }}
                    className="text-xs font-semibold text-[#711B2B] hover:underline cursor-pointer"
                  >
                    Forgot Password?
                  </button>
                </div>
                <div className="relative">
                  <input
                    id="admin-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    disabled={submitting || rateLimit.isLocked}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full pl-3.5 pr-10 py-2.5 rounded-lg border border-[#711B2B]/25 text-sm focus:outline-none focus:border-[#711B2B] disabled:bg-neutral-100 disabled:text-neutral-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#292323]/55 hover:text-[#711B2B] cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {!rateLimit.isLocked && rateLimit.failedAttempts > 0 && (
                <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-1.5">
                  Failed attempts: <span className="font-mono-num font-bold">{rateLimit.failedAttempts}/{MAX_FAILED_LOGIN_ATTEMPTS}</span> ·{' '}
                  {rateLimit.attemptsRemaining}{' '}
                  {rateLimit.attemptsRemaining === 1 ? 'try' : 'tries'} left before a 5-minute
                  lockout.
                </p>
              )}

              <button
                type="submit"
                disabled={submitting || rateLimit.isLocked}
                className="w-full inline-flex items-center justify-center gap-2 py-3 rounded-lg bg-[#711B2B] text-white text-sm font-semibold hover:bg-[#4B101C] disabled:opacity-55 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {rateLimit.isLocked ? (
                  <>
                    <Lock className="w-4 h-4" />
                    Locked ({formatLockoutCountdown(rateLimit.remainingMs)})
                  </>
                ) : (
                  <>
                    <KeyRound className="w-4 h-4" />
                    {submitting ? 'Signing In...' : 'Sign In to Admin Dashboard'}
                  </>
                )}
              </button>
            </form>
          )}

          <div className="pt-3 border-t border-[#292323]/10 text-center">
            <button
              type="button"
              onClick={() => onNavigate('home')}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#711B2B] hover:underline cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Customer Website
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
