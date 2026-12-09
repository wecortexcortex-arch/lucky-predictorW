import { createStart, createCsrfMiddleware, createMiddleware } from "@tanstack/react-start";

import { renderErrorPage } from "./lib/error-page";
import { attachFirebaseAuth } from "@/lib/firebase/auth-attacher";

function isTrustedOrigin(originValue: string, request: Request): boolean {
  try {
    const parsedOrigin = new URL(originValue);
    const parsedReq = new URL(request.url);
    if (parsedOrigin.origin === parsedReq.origin) return true;

    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    const hostHeader = request.headers.get("host")?.trim();
    const candidateHosts = [forwardedHost, hostHeader].filter(Boolean) as string[];
    if (candidateHosts.includes(parsedOrigin.host)) return true;
  } catch {
    return false;
  }

  // Browser ambient credentials (cookies) are never attached to Authorization: Bearer headers.
  const authHeader = request.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) return true;

  return false;
}

const errorMiddleware = createMiddleware().server(async ({ next, request }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith("/_serverFn/") || pathname.startsWith("/api/")) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
  secFetchSite: (value, ctx) => {
    if (value === "same-origin") return true;
    const origin = ctx.request.headers.get("origin");
    if (origin && isTrustedOrigin(origin, ctx.request)) return true;
    const authHeader = ctx.request.headers.get("authorization");
    return Boolean(authHeader?.startsWith("Bearer "));
  },
  origin: (origin, ctx) => isTrustedOrigin(origin, ctx.request),
  allowRequestsWithoutOriginCheck: false,
});

export const startInstance = createStart(() => ({
  functionMiddleware: [attachFirebaseAuth],
  requestMiddleware: [errorMiddleware, csrfMiddleware],
}));
