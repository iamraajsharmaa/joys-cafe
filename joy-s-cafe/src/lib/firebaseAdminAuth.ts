import {
  EmailAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  updateProfile,
  type User,
} from 'firebase/auth';
import { apiRequest } from './api';
import { firebaseAuth } from './firebaseRtdb';
import type { AdminSession } from '../types';

export const ADMIN_LOGIN_LIMIT_STORAGE_KEY = 'joys_cafe_admin_login_limit_v1';
export const MAX_FAILED_LOGIN_ATTEMPTS = 3;
export const LOGIN_LOCKOUT_DURATION_MS = 5 * 60 * 1000;

export interface LoginRateLimitState {
  failedAttempts: number;
  lockedUntil: number;
  remainingMs: number;
  isLocked: boolean;
  attemptsRemaining: number;
}

interface StoredLimitPayload {
  failedAttempts: number;
  lockedUntil: number;
}

function readStoredLimit(): StoredLimitPayload {
  try {
    const raw = localStorage.getItem(ADMIN_LOGIN_LIMIT_STORAGE_KEY);
    if (!raw) return { failedAttempts: 0, lockedUntil: 0 };
    const parsed = JSON.parse(raw) as Partial<StoredLimitPayload>;
    const failedAttempts = Math.max(0, Math.floor(Number(parsed.failedAttempts) || 0));
    const lockedUntil = Math.max(0, Math.floor(Number(parsed.lockedUntil) || 0));
    return { failedAttempts, lockedUntil };
  } catch {
    return { failedAttempts: 0, lockedUntil: 0 };
  }
}

function writeStoredLimit(payload: StoredLimitPayload): void {
  try {
    localStorage.setItem(ADMIN_LOGIN_LIMIT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage restriction errors
  }
}

export function clearLoginRateLimit(): void {
  try {
    localStorage.removeItem(ADMIN_LOGIN_LIMIT_STORAGE_KEY);
  } catch {
    // Ignore storage restriction errors
  }
}

export function getLoginRateLimitState(nowMs = Date.now()): LoginRateLimitState {
  const stored = readStoredLimit();

  // If a previous lock has expired, reset automatically
  if (stored.lockedUntil > 0 && nowMs >= stored.lockedUntil) {
    clearLoginRateLimit();
    return {
      failedAttempts: 0,
      lockedUntil: 0,
      remainingMs: 0,
      isLocked: false,
      attemptsRemaining: MAX_FAILED_LOGIN_ATTEMPTS,
    };
  }

  const remainingMs = stored.lockedUntil > nowMs ? stored.lockedUntil - nowMs : 0;
  const isLocked = remainingMs > 0;
  const attemptsRemaining = isLocked
    ? 0
    : Math.max(0, MAX_FAILED_LOGIN_ATTEMPTS - stored.failedAttempts);

  return {
    failedAttempts: stored.failedAttempts,
    lockedUntil: stored.lockedUntil,
    remainingMs,
    isLocked,
    attemptsRemaining,
  };
}

export function recordFailedLoginAttempt(nowMs = Date.now()): LoginRateLimitState {
  const current = getLoginRateLimitState(nowMs);
  if (current.isLocked) {
    return current;
  }

  const nextFailed = current.failedAttempts + 1;
  const lockedUntil =
    nextFailed >= MAX_FAILED_LOGIN_ATTEMPTS ? nowMs + LOGIN_LOCKOUT_DURATION_MS : 0;

  writeStoredLimit({
    failedAttempts: nextFailed,
    lockedUntil,
  });

  return getLoginRateLimitState(nowMs);
}

export function formatLockoutCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface MappedAuthError {
  message: string;
  countsAsFailedAttempt: boolean;
}

export function mapFirebaseAuthError(error: unknown): MappedAuthError {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';

  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
      return {
        message: 'Incorrect email or password. Please double-check your credentials and try again.',
        countsAsFailedAttempt: true,
      };
    case 'auth/wrong-password':
      return {
        message: 'Wrong password. Please try again or use "Forgot Password?" to reset it.',
        countsAsFailedAttempt: true,
      };
    case 'auth/user-not-found':
      return {
        message: 'No admin account was found with this email address.',
        countsAsFailedAttempt: true,
      };
    case 'auth/invalid-email':
      return {
        message: 'Please enter a valid email address (for example, owner@joyscafe.com).',
        countsAsFailedAttempt: false,
      };
    case 'auth/missing-password':
      return {
        message: 'Please enter your password to sign in.',
        countsAsFailedAttempt: false,
      };
    case 'auth/user-disabled':
      return {
        message: 'This admin account has been disabled in Firebase Authentication.',
        countsAsFailedAttempt: false,
      };
    case 'auth/too-many-requests':
      return {
        message:
          'Too many unsuccessful sign-in attempts. Access is temporarily paused—please wait a few minutes or reset your password.',
        countsAsFailedAttempt: true,
      };
    case 'auth/network-request-failed':
      return {
        message: 'Network error. Please check your internet connection and try again.',
        countsAsFailedAttempt: false,
      };
    case 'auth/operation-not-allowed':
      return {
        message:
          'Email/Password sign-in is not enabled yet in Firebase Console. Enable it under Authentication → Sign-in method.',
        countsAsFailedAttempt: false,
      };
    case 'auth/weak-password':
      return {
        message: 'Please choose a stronger password with at least 6 characters.',
        countsAsFailedAttempt: false,
      };
    case 'auth/requires-recent-login':
      return {
        message: 'For security, please log out and sign back in before changing your password.',
        countsAsFailedAttempt: false,
      };
    default: {
      if (error instanceof Error && error.message) {
        return {
          message: error.message,
          countsAsFailedAttempt: false,
        };
      }
      return {
        message: 'Unable to complete authentication right now. Please try again.',
        countsAsFailedAttempt: false,
      };
    }
  }
}

export async function exchangeFirebaseUserForAdminSession(
  user: User,
  forceRefresh = false,
): Promise<AdminSession> {
  const idToken = await user.getIdToken(forceRefresh);
  const res = await apiRequest<{
    token: string;
    admin: { id: number; displayName: string; username: string; email: string };
  }>('/api/admin/auth/firebase', {
    method: 'POST',
    token: idToken,
  });

  return {
    token: res.token,
    ...res.admin,
  };
}

export async function signInAdminWithEmail(
  email: string,
  password: string,
): Promise<AdminSession> {
  const credential = await signInWithEmailAndPassword(firebaseAuth, email.trim(), password);
  const session = await exchangeFirebaseUserForAdminSession(credential.user, true);
  clearLoginRateLimit();
  return session;
}

export async function sendAdminPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(firebaseAuth, email.trim());
}

export async function signOutAdmin(): Promise<void> {
  await signOut(firebaseAuth);
}

export function subscribeToAdminAuthState(
  callback: (user: User | null) => void,
): () => void {
  return onAuthStateChanged(firebaseAuth, callback);
}

export async function updateFirebaseOwnerProfile(options: {
  displayName?: string;
  currentPassword?: string;
  newPassword?: string;
}): Promise<AdminSession> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.email) {
    throw new Error('You must be signed in with Firebase to update account details.');
  }

  if (options.displayName && options.displayName.trim().length >= 2) {
    await updateProfile(user, { displayName: options.displayName.trim() });
  }

  if (options.newPassword) {
    if (!options.currentPassword) {
      throw new Error('Please enter your current password to set a new password.');
    }
    const cred = EmailAuthProvider.credential(user.email, options.currentPassword);
    await reauthenticateWithCredential(user, cred);
    await updatePassword(user, options.newPassword);
  }

  return exchangeFirebaseUserForAdminSession(user, true);
}
