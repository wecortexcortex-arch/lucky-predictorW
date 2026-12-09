import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireFirebaseAuth } from "@/lib/firebase/auth-middleware";

export interface PlanCatalogItem {
  id: "free" | "pro_monthly" | "pro_yearly" | "lifetime_byok";
  name: string;
  priceLabel: string;
  cadence: string;
  badge?: string;
  description: string;
  features: string[];
}

export const PLAN_CATALOG: PlanCatalogItem[] = [
  {
    id: "free",
    name: "Base",
    priceLabel: "$0",
    cadence: "siempre gratis",
    description: "Historial privado offline-first para comenzar a medir tu racha real.",
    features: [
      "Historial privado sincronizado y modo sin conexión",
      "Tasa de acierto + Intervalo de Wilson al 95%",
      "Cuotas, unidades (ROI) y auditoría básica",
      "Usa tus propias API keys (BYOK) cuando quieras",
    ],
  },
  {
    id: "pro_monthly",
    name: "Racha Pro",
    priceLabel: "$7.99",
    cadence: "USD / mes",
    badge: "Más elegido",
    description:
      "Convierte tus capturas y pronósticos en auditoría automática sin configurar claves.",
    features: [
      "Lectura automática de capturas de ticket (IA Vision OCR)",
      "Auditoría completa de Tipsters y detección de pérdidas",
      "Búsqueda en vivo (Parallel) y análisis IA incluidos",
      "Exportación CSV con ROI, cuotas y unidades",
    ],
  },
  {
    id: "pro_yearly",
    name: "Racha Pro Anual",
    priceLabel: "$59",
    cadence: "USD / año (ahorras 38%)",
    description: "Todo Racha Pro durante 12 meses a menos de $5 USD al mes.",
    features: [
      "Todo lo incluido en Racha Pro mensual",
      "Prioridad en extracción OCR de tickets multi-casa",
      "Facturación anual con cancelación en 1 clic",
    ],
  },
  {
    id: "lifetime_byok",
    name: "BYOK Lifetime",
    priceLabel: "$29",
    cadence: "pago único",
    badge: "Early Bird",
    description: "Para traders y analistas que prefieren traer sus propias API keys de por vida.",
    features: [
      "Desbloqueo permanente sin suscripciones mensuales",
      "Auditoría ilimitada de Tipsters, ROI y categorías",
      "OCR Vision y análisis multi-LLM usando tus claves",
    ],
  },
];

function resolveSafeReturnOrigin(): string {
  const req = getRequest();
  const originHeader = req?.headers?.get("origin");
  if (originHeader) {
    try {
      const parsed = new URL(originHeader);
      if (parsed.protocol === "https:" || parsed.hostname === "localhost") {
        return parsed.origin;
      }
    } catch {
      // fall through
    }
  }
  const host =
    req?.headers?.get("x-forwarded-host")?.split(",")[0]?.trim() || req?.headers?.get("host");
  const proto = req?.headers?.get("x-forwarded-proto") || "https";
  if (host) return `${proto}://${host}`;
  return "http://localhost:3000";
}

export const getBillingConfigStatus = createServerFn({ method: "GET" }).handler(async () => {
  const { getPublicBillingConfig } = await import("./billing.server");
  return getPublicBillingConfig();
});

export const getUserBillingStatus = createServerFn({ method: "POST" })
  .middleware([requireFirebaseAuth])
  .handler(async ({ context }) => {
    const { fetchStripeBillingStatus } = await import("./billing.server");
    try {
      return await fetchStripeBillingStatus({
        userId: context.userId,
        email: context.email,
      });
    } catch (err) {
      console.error("getUserBillingStatus error:", err);
      const { getPublicBillingConfig } = await import("./billing.server");
      return {
        ...getPublicBillingConfig(),
        activePlan: "free" as const,
        status: "free" as const,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        hasCustomer: false,
      };
    }
  });

export const createStripeCheckout = createServerFn({ method: "POST" })
  .middleware([requireFirebaseAuth])
  .inputValidator(
    z.object({
      plan: z.enum(["pro_monthly", "pro_yearly", "lifetime_byok"]),
    }),
  )
  .handler(async ({ data, context }) => {
    const { createCheckoutSessionForUser } = await import("./billing.server");
    try {
      return await createCheckoutSessionForUser({
        userId: context.userId,
        email: context.email,
        plan: data.plan,
        returnOrigin: resolveSafeReturnOrigin(),
      });
    } catch (err) {
      console.error("createStripeCheckout error:", err);
      return { error: "No se pudo iniciar el pago con Stripe. Inténtalo de nuevo." };
    }
  });

export const verifyStripeCheckout = createServerFn({ method: "POST" })
  .middleware([requireFirebaseAuth])
  .inputValidator(
    z.object({
      sessionId: z.string().min(8).max(200),
    }),
  )
  .handler(async ({ data, context }) => {
    const { verifyCheckoutSessionForUser } = await import("./billing.server");
    try {
      return await verifyCheckoutSessionForUser({
        userId: context.userId,
        sessionId: data.sessionId,
      });
    } catch (err) {
      console.error("verifyStripeCheckout error:", err);
      return { verified: false, error: "No se pudo verificar el pago en Stripe." };
    }
  });

export const createStripePortal = createServerFn({ method: "POST" })
  .middleware([requireFirebaseAuth])
  .handler(async ({ context }) => {
    const { createPortalSessionForUser } = await import("./billing.server");
    try {
      return await createPortalSessionForUser({
        userId: context.userId,
        email: context.email,
        returnOrigin: resolveSafeReturnOrigin(),
      });
    } catch (err) {
      console.error("createStripePortal error:", err);
      return { error: "No se pudo abrir el portal de suscripción." };
    }
  });
