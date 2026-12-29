import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, signInAnonymously, type Auth } from 'firebase/auth';
import { getDatabase, type Database } from 'firebase/database';

const env = import.meta.env;
const config = {
  apiKey: env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  databaseURL: env.VITE_FIREBASE_DATABASE_URL as string | undefined,
  projectId: env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: env.VITE_FIREBASE_APP_ID as string | undefined,
};

export const isFirebaseConfigured = Boolean(config.apiKey && config.databaseURL && config.projectId);

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Database | null = null;

function init() {
  if (!isFirebaseConfigured) throw new Error('FIREBASE_NOT_CONFIGURED');
  if (!app) {
    app = initializeApp(config);
    auth = getAuth(app);
    db = getDatabase(app);
  }
  return { auth: auth!, db: db! };
}

export function getDb(): Database {
  return init().db;
}

let userPromise: Promise<string> | null = null;

/** Anonymous sign-in. The same uid is restored after page reloads (Firebase persists the session). */
export function ensureUser(): Promise<string> {
  if (!userPromise) {
    const { auth } = init();
    userPromise = (async () => {
      await auth.authStateReady();
      if (!auth.currentUser) await signInAnonymously(auth);
      return auth.currentUser!.uid;
    })().catch((e) => {
      userPromise = null;
      throw e;
    });
  }
  return userPromise;
}
