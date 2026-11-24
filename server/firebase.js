import 'dotenv/config';
import fs from 'node:fs';
import admin from 'firebase-admin';
import { InMemoryFirestore } from './lib/inMemoryFirestore.js';

/**
 * Firebase Admin SDK bootstrap & Offline In-Memory Fallback.
 *
 * Automatically detects whether live credentials exist:
 * 1. GOOGLE_APPLICATION_CREDENTIALS file (exists on disk)
 * 2. FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY env vars
 * 3. Otherwise: launches high-fidelity InMemoryFirestore for instant zero-config runs.
 */

let firestoreInstance;

function hasValidCredentials() {
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS && fs.existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
    return 'file';
  }
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  if (clientEmail && privateKey && clientEmail.includes('@') && privateKey.includes('BEGIN PRIVATE KEY')) {
    return 'env';
  }
  return false;
}

const credType = hasValidCredentials();

if (credType) {
  const projectId = process.env.FIREBASE_PROJECT_ID || 'roadguard-prod';
  if (!admin.apps.length) {
    if (credType === 'file') {
      admin.initializeApp({
        credential: admin.credential.applicationDefault(),
        projectId,
      });
    } else {
      admin.initializeApp({
        credential: admin.credential.cert({
          projectId,
          clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
          privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
        }),
        projectId,
      });
    }
  }
  firestoreInstance = admin.firestore();
  console.log('[Firebase] Connected to live Cloud Firestore project:', projectId);
} else {
  console.log('[Firebase] No Google Cloud credentials detected. Operating in High-Fidelity Local In-Memory Firestore mode.');
  firestoreInstance = new InMemoryFirestore();
}

export const firestore = firestoreInstance;
export const FieldValue = admin.firestore?.FieldValue || {
  serverTimestamp: () => Date.now(),
  increment: (n) => n,
};
export default admin;
