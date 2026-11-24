import 'dotenv/config';
import admin from 'firebase-admin';

/**
 * Firebase Admin SDK bootstrap.
 *
 * Supports:
 *   1. GOOGLE_APPLICATION_CREDENTIALS=/path/to/serviceAccount.json (local dev)
 *   2. FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY env vars (cloud hosts)
 *   3. FIRESTORE_EMULATOR_HOST / NODE_ENV=test (local offline testing & emulators)
 */
function buildAppOptions() {
  const projectId = process.env.FIREBASE_PROJECT_ID || 'demo-roadguard';

  if (process.env.FIRESTORE_EMULATOR_HOST || process.env.NODE_ENV === 'test') {
    return { projectId };
  }

  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    return { credential: admin.credential.applicationDefault(), projectId };
  }

  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n');

  if (clientEmail && privateKey) {
    return { credential: admin.credential.cert({ projectId, clientEmail, privateKey }), projectId };
  }

  // Graceful fallback for offline demo / clean clone testing
  if (process.env.NODE_ENV !== 'production') {
    console.warn('[Firebase] No production credentials provided. Initializing in local/demo mode for project:', projectId);
    return { projectId };
  }

  throw new Error(
    'Firebase credentials missing. Set GOOGLE_APPLICATION_CREDENTIALS, or ' +
    'FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY in server/.env'
  );
}

if (!admin.apps.length) {
  admin.initializeApp(buildAppOptions());
}

export const firestore = admin.firestore();
export const FieldValue = admin.firestore.FieldValue;
export default admin;
