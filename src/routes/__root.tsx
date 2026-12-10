import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";

import {
  auth,
  consumeGoogleRedirectResult,
  PENDING_GOOGLE_REDIRECT_KEY,
  prewarmGoogleAuth,
  pushAuthDebug,
  REDIRECT_STORAGE_BLOCKED_KEY,
} from "@/lib/firebase/client";
import { AuthContext } from "@/components/racha/auth-context";

import appCss from "../styles.css?url";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Página no encontrada</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          La ruta que buscas no existe o fue movida.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            activeProps={{ className: "" }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Ir al resumen
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          No se pudo cargar esta página
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Ocurrió un error inesperado. Puedes intentar recargar o volver al inicio.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Reintentar
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Ir al inicio
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "theme-color", content: "#1c1e26" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" },
      { name: "apple-mobile-web-app-title", content: "Racha" },
      { title: "Racha · Tu suerte en números" },
      {
        name: "description",
        content: "Tu historial privado de pronósticos, aciertos, fallos y análisis estadístico.",
      },
      { property: "og:title", content: "Racha · Tu suerte en números" },
      {
        property: "og:description",
        content: "Tu historial privado de pronósticos, aciertos, fallos y análisis estadístico.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&family=IBM+Plex+Mono:wght@400;500;600&display=swap",
      },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      { rel: "icon", type: "image/svg+xml", href: "/icon.svg" },
      { rel: "icon", href: "/favicon.ico", type: "image/x-icon" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="es" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body suppressHydrationWarning>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    prewarmGoogleAuth();
    void consumeGoogleRedirectResult()
      .then((result) => {
        if (typeof window === "undefined") return;
        const pendingAtRaw = window.sessionStorage.getItem(PENDING_GOOGLE_REDIRECT_KEY);
        window.sessionStorage.removeItem(PENDING_GOOGLE_REDIRECT_KEY);
        const pendingAgeMs = pendingAtRaw ? Date.now() - Number(pendingAtRaw) : null;
        pushAuthDebug("redirect:result", {
          hasResult: Boolean(result?.user),
          uid: result?.user?.uid ?? null,
          pendingAgeMs,
          currentUserUid: auth.currentUser?.uid ?? null,
        });
        if (result?.user) {
          window.sessionStorage.removeItem(REDIRECT_STORAGE_BLOCKED_KEY);
          return;
        }
        if (pendingAgeMs !== null && pendingAgeMs < 5 * 60 * 1000 && !auth.currentUser) {
          window.sessionStorage.setItem(REDIRECT_STORAGE_BLOCKED_KEY, "1");
          window.dispatchEvent(new CustomEvent("racha:redirect-storage-blocked"));
        }
      })
      .catch((err) => {
        pushAuthDebug("redirect:result-err", {
          code: (err as { code?: string })?.code ?? "unknown",
          message: err instanceof Error ? err.message : String(err),
        });
        console.error("[Racha Auth redirect]", err);
        if (typeof window !== "undefined") {
          window.sessionStorage.removeItem(PENDING_GOOGLE_REDIRECT_KEY);
        }
      });
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      pushAuthDebug("auth:state", {
        hasUser: Boolean(firebaseUser),
        uid: firebaseUser?.uid ?? null,
      });
      setUser(firebaseUser);
      setReady(true);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (import.meta.env.PROD) {
      import("virtual:pwa-register")
        .then(({ registerSW }) => {
          registerSW({ immediate: true });
        })
        .catch(() => {
          // PWA registration skipped when SW unsupported
        });
      return;
    }

    // Unregister any stale dev Service Worker and wipe cached Workbox responses so dev SSR HTML
    // always matches live Vite modules.
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.getRegistrations().then((regs) => {
        for (const reg of regs) {
          void reg.unregister();
        }
      });
    }
    if ("caches" in window) {
      void caches.keys().then((keys) => {
        for (const key of keys) {
          void caches.delete(key);
        }
      });
    }
  }, []);

  const authValue = useMemo(() => ({ user, ready }), [user, ready]);

  return (
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={authValue}>
        <Outlet />
      </AuthContext.Provider>
    </QueryClientProvider>
  );
}
