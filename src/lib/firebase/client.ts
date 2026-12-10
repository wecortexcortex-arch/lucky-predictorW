import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
} from "firebase/auth";
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from "firebase/firestore";
import firebaseConfig from "../../../firebase-applet-config.json";

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null | undefined;
    email?: string | null | undefined;
    emailVerified?: boolean | null | undefined;
    isAnonymous?: boolean | null | undefined;
    tenantId?: string | null | undefined;
    providerInfo?: {
      providerId?: string | null | undefined;
      email?: string | null | undefined;
    }[];
  };
}

function resolveFirebaseConfig() {
  if (typeof window === "undefined") return firebaseConfig;
  // Managed AI Studio projects pre-authorize `<projectId>.firebaseapp.com/__/auth/handler`
  // and restrict editing Cloud OAuth redirect URIs (`oauthconfig.editor`). Only override
  // `authDomain` when explicitly requested via VITE_FIREBASE_AUTH_DOMAIN on a custom project.
  const overrideDomain = (
    import.meta.env["VITE_FIREBASE_AUTH_DOMAIN"] as string | undefined
  )?.trim();
  if (overrideDomain) {
    return { ...firebaseConfig, authDomain: overrideDomain };
  }
  return firebaseConfig;
}

const resolvedConfig = resolveFirebaseConfig();
export const resolvedAuthDomain: string = resolvedConfig.authDomain;
const app: FirebaseApp = getApps().length ? getApp() : initializeApp(resolvedConfig);

let firestoreInstance: Firestore;
try {
  firestoreInstance = initializeFirestore(
    app,
    typeof window !== "undefined"
      ? {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        }
      : {},
    firebaseConfig.firestoreDatabaseId,
  );
} catch {
  firestoreInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

export const db: Firestore = firestoreInstance;
export const auth: Auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) ?? [],
    },
    operationType,
    path,
  };
  console.error("Firestore Error:", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  if (typeof window === "undefined") return;
  if (typeof navigator !== "undefined" && !navigator.onLine) return;
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Please check your Firebase configuration.");
    }
  }
}

void testConnection();

// Pre-initializes Firebase Auth's gapi + /__/auth/iframe resolver before user click so desktop
// browsers (notably Firefox) do not expire transient user activation waiting on network loads.
export function prewarmGoogleAuth() {
  if (typeof window === "undefined") return;
  const internalAuth = auth as unknown as {
    _popupRedirectResolver?: { _initialize?: (authInstance: Auth) => Promise<unknown> };
  };
  void internalAuth._popupRedirectResolver?._initialize?.(auth)?.catch(() => {
    // Ignore prewarm failures; signInWithGoogle retries normally on click.
  });
}

export async function signInWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function signInWithGoogleRedirect() {
  return signInWithRedirect(auth, googleProvider);
}

export async function consumeGoogleRedirectResult() {
  return getRedirectResult(auth);
}

export async function signOutFirebase() {
  return signOut(auth);
}
