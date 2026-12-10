import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
  type PopupRedirectResolver,
  type UserCredential,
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

function readViteEnv(name: string): string | undefined {
  const raw = (import.meta.env as Record<string, unknown>)[name];
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function resolveFirebaseConfig() {
  // Dynamically honor VITE_FIREBASE_* environment overrides (for custom/self-owned
  // Firebase projects on Vercel) while defaulting cleanly to firebase-applet-config.json.
  return {
    ...firebaseConfig,
    apiKey: readViteEnv("VITE_FIREBASE_API_KEY") ?? firebaseConfig.apiKey,
    authDomain: readViteEnv("VITE_FIREBASE_AUTH_DOMAIN") ?? firebaseConfig.authDomain,
    projectId: readViteEnv("VITE_FIREBASE_PROJECT_ID") ?? firebaseConfig.projectId,
    storageBucket: readViteEnv("VITE_FIREBASE_STORAGE_BUCKET") ?? firebaseConfig.storageBucket,
    messagingSenderId:
      readViteEnv("VITE_FIREBASE_MESSAGING_SENDER_ID") ?? firebaseConfig.messagingSenderId,
    appId: readViteEnv("VITE_FIREBASE_APP_ID") ?? firebaseConfig.appId,
    firestoreDatabaseId:
      readViteEnv("VITE_FIREBASE_DATABASE_ID") ?? firebaseConfig.firestoreDatabaseId,
  };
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
    resolvedConfig.firestoreDatabaseId,
  );
} catch {
  firestoreInstance = getFirestore(app, resolvedConfig.firestoreDatabaseId);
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

type InternalResolver = {
  _shouldInitProactively: boolean;
  _initialize: (a: unknown) => Promise<unknown>;
  _openPopup: (a: unknown, p: unknown, t: unknown, e?: string) => Promise<unknown>;
  _openRedirect: (a: unknown, p: unknown, t: unknown, e?: string) => Promise<void>;
  _isIframeWebStorageSupported: (a: unknown, cb: (support: boolean) => unknown) => void;
  _redirectPersistence: unknown;
  _originValidation: (a: unknown) => Promise<void>;
  _completeRedirectFn: (...args: unknown[]) => Promise<unknown>;
  _overrideRedirectResult: (...args: unknown[]) => void;
};

let pendingPopupWindow: Window | null = null;
const nativeWindowOpen = typeof window !== "undefined" ? window.open.bind(window) : undefined;

function openPopupSynchronously(): Window | null {
  if (typeof window === "undefined" || !nativeWindowOpen) return null;
  const width = 500;
  const height = 600;
  const left = Math.max(Math.round((window.screen.availWidth - width) / 2), 0);
  const top = Math.max(Math.round((window.screen.availHeight - height) / 2), 0);
  const features = `location=yes,resizable=yes,statusbar=yes,toolbar=no,scrollbars=yes,width=${width},height=${height},top=${top},left=${left}`;
  const win = nativeWindowOpen("", `racha_google_auth_${Date.now()}`, features);
  if (win) {
    try {
      win.document.title = "Conectando con Google · Racha";
      win.document.body.innerHTML =
        '<div style="font-family:system-ui,-apple-system,sans-serif;background:#1c1e26;color:#f4f4f5;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;font-size:15px;">Conectando con Google…</div>';
    } catch {
      // Ignore DOM restrictions on pre-opened window.
    }
  }
  return win;
}

class SyncPopupRedirectResolver {
  private readonly base: InternalResolver;

  constructor() {
    const internalAuth = auth as unknown as { _popupRedirectResolver?: InternalResolver };
    if (!internalAuth._popupRedirectResolver) {
      throw new Error("Firebase popup resolver not initialized.");
    }
    this.base = internalAuth._popupRedirectResolver;
  }

  get _shouldInitProactively() {
    return this.base._shouldInitProactively;
  }

  get _redirectPersistence() {
    return this.base._redirectPersistence;
  }

  get _completeRedirectFn() {
    return this.base._completeRedirectFn;
  }

  get _overrideRedirectResult() {
    return this.base._overrideRedirectResult;
  }

  _initialize(a: unknown) {
    return this.base._initialize(a);
  }

  _originValidation(a: unknown) {
    return this.base._originValidation(a);
  }

  _isIframeWebStorageSupported(a: unknown, cb: (support: boolean) => unknown) {
    return this.base._isIframeWebStorageSupported(a, cb);
  }

  _openRedirect(a: unknown, p: unknown, t: unknown, e?: string) {
    return this.base._openRedirect(a, p, t, e);
  }

  async _openPopup(a: unknown, p: unknown, t: unknown, e?: string) {
    const win = pendingPopupWindow;
    pendingPopupWindow = null;
    if (!win || win.closed || typeof window === "undefined" || !nativeWindowOpen) {
      return this.base._openPopup(a, p, t, e);
    }

    window.open = ((url?: string | URL, target?: string, features?: string) => {
      const urlStr = typeof url === "string" ? url : (url?.toString() ?? "");
      if (urlStr.includes("/__/auth/handler") || urlStr.includes("/emulator/auth/handler")) {
        try {
          win.location.replace(urlStr);
          return win;
        } catch {
          return nativeWindowOpen(urlStr, target, features);
        }
      }
      return nativeWindowOpen(url, target, features);
    }) as typeof window.open;

    try {
      return await this.base._openPopup(a, p, t, e);
    } finally {
      window.open = nativeWindowOpen;
    }
  }
}

export const PENDING_GOOGLE_REDIRECT_KEY = "racha_pending_google_redirect";
export const REDIRECT_STORAGE_BLOCKED_KEY = "racha_redirect_storage_blocked";

export function signInWithGoogle(): Promise<UserCredential> {
  // Open the popup synchronously inside the click call stack before Firebase runs any async
  // iframe/URL work, preventing Firefox from blocking window.open() as an async popup.
  const preOpened = openPopupSynchronously();
  if (!preOpened) {
    return signInWithPopup(auth, googleProvider);
  }
  pendingPopupWindow = preOpened;
  return signInWithPopup(
    auth,
    googleProvider,
    SyncPopupRedirectResolver as unknown as PopupRedirectResolver,
  ).catch((err) => {
    if (pendingPopupWindow === preOpened) {
      pendingPopupWindow = null;
    }
    try {
      if (!preOpened.closed) {
        preOpened.close();
      }
    } catch {
      // Ignore cross-origin close restrictions.
    }
    throw err;
  });
}

export async function signInWithGoogleRedirect() {
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(PENDING_GOOGLE_REDIRECT_KEY, String(Date.now()));
      window.sessionStorage.removeItem(REDIRECT_STORAGE_BLOCKED_KEY);
    } catch {
      // Ignore storage errors in strict privacy modes.
    }
  }
  return signInWithRedirect(auth, googleProvider);
}

export async function consumeGoogleRedirectResult() {
  return getRedirectResult(auth);
}

export async function signOutFirebase() {
  return signOut(auth);
}
