import { createMiddleware } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import firebaseConfig from "../../../firebase-applet-config.json";

export const requireFirebaseAuth = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const request = getRequest();
    const authHeader = request?.headers?.get("authorization");

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new Error("Unauthorized: Inicia sesión con Google para usar esta función.");
    }

    const idToken = authHeader.slice("Bearer ".length).trim();
    if (!idToken || idToken.split(".").length !== 3) {
      throw new Error("Unauthorized: Token de sesión inválido.");
    }

    let verifyRes: Response;
    const firebaseApiKey = process.env["VITE_FIREBASE_API_KEY"]?.trim() || firebaseConfig.apiKey;
    try {
      verifyRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idToken }),
          signal: AbortSignal.timeout(8000),
        },
      );
    } catch {
      throw new Error(
        "Unauthorized: No se pudo verificar tu sesión con Google. Inténtalo de nuevo.",
      );
    }

    if (!verifyRes.ok) {
      throw new Error("Unauthorized: Tu sesión expiró. Vuelve a iniciar sesión.");
    }

    const body = (await verifyRes.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const verifiedUser = body.users?.[0];
    if (!verifiedUser?.localId) {
      throw new Error("Unauthorized: Usuario no verificado.");
    }

    return next({
      context: {
        userId: verifiedUser.localId,
        email: verifiedUser.email ?? "",
      },
    });
  },
);
