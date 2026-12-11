import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const FIREBASE_PROJECT_ID =
  process.env['VITE_FIREBASE_PROJECT_ID']?.trim() ||
  process.env['FIREBASE_PROJECT_ID']?.trim() ||
  'joy-s-cafe';

let adminAppInstance: App | null = null;

function getFirebaseAdminApp(): App {
  if (adminAppInstance) {
    return adminAppInstance;
  }
  const existing = getApps();
  if (existing.length > 0) {
    adminAppInstance = getApp();
    return adminAppInstance;
  }
  adminAppInstance = initializeApp({
    projectId: FIREBASE_PROJECT_ID,
  });
  return adminAppInstance;
}

export interface VerifiedFirebaseAdmin {
  uid: string;
  email: string;
  displayName: string;
}

function isEmailAllowed(email: string): boolean {
  const rawAllowlist = process.env['ADMIN_ALLOWED_EMAILS']?.trim();
  if (!rawAllowlist) {
    return true;
  }
  const allowed = rawAllowlist
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) {
    return true;
  }
  return allowed.includes(email.toLowerCase());
}

/**
 * Verifies a Firebase ID Token cryptographically against Google's public certs
 * for FIREBASE_PROJECT_ID. Requires no IAM roles or service account keys.
 */
export async function verifyFirebaseIdToken(
  idToken: string,
): Promise<VerifiedFirebaseAdmin | null> {
  const trimmed = idToken.trim();
  if (!trimmed || trimmed.split('.').length !== 3) {
    return null;
  }
  try {
    const app = getFirebaseAdminApp();
    const decoded = await getAuth(app).verifyIdToken(trimmed);
    const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
    if (!email) {
      return null;
    }
    if (!isEmailAllowed(email)) {
      return null;
    }
    const rawName =
      typeof decoded['name'] === 'string' && decoded['name'].trim()
        ? decoded['name'].trim()
        : email.split('@')[0] || 'Cafe Owner';

    return {
      uid: decoded.uid,
      email,
      displayName: rawName,
    };
  } catch {
    return null;
  }
}
