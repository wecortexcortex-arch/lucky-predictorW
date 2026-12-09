export type BillingPlanId = "free" | "pro_monthly" | "pro_yearly" | "lifetime_byok";

export interface BillingStatus {
  billingConfigured: boolean;
  availablePlans: {
    pro_monthly: boolean;
    pro_yearly: boolean;
    lifetime_byok: boolean;
  };
  activePlan: BillingPlanId;
  status: "free" | "active" | "trialing" | "past_due" | "canceled";
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  hasCustomer: boolean;
}

const STRIPE_API_BASE = "https://api.stripe.com/v1";

function getStripeConfig() {
  const secretKey = process.env["STRIPE_SECRET_KEY"]?.trim() ?? "";
  const proMonthlyPrice = process.env["STRIPE_PRICE_PRO_MONTHLY"]?.trim() ?? "";
  const proYearlyPrice = process.env["STRIPE_PRICE_PRO_YEARLY"]?.trim() ?? "";
  const lifetimePrice = process.env["STRIPE_PRICE_LIFETIME_BYOK"]?.trim() ?? "";

  return {
    secretKey,
    prices: {
      pro_monthly: proMonthlyPrice,
      pro_yearly: proYearlyPrice,
      lifetime_byok: lifetimePrice,
    },
    configured: Boolean(secretKey && (proMonthlyPrice || proYearlyPrice || lifetimePrice)),
  };
}

export function getPublicBillingConfig() {
  const cfg = getStripeConfig();
  return {
    billingConfigured: cfg.configured,
    availablePlans: {
      pro_monthly: Boolean(cfg.secretKey && cfg.prices.pro_monthly),
      pro_yearly: Boolean(cfg.secretKey && cfg.prices.pro_yearly),
      lifetime_byok: Boolean(cfg.secretKey && cfg.prices.lifetime_byok),
    },
  };
}

async function stripeGet<T>(secretKey: string, path: string): Promise<T> {
  const res = await fetch(`${STRIPE_API_BASE}${path}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${secretKey}`,
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Stripe GET ${path} failed (${res.status}): ${body.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

async function stripePostForm<T>(
  secretKey: string,
  path: string,
  params: URLSearchParams,
): Promise<T> {
  const res = await fetch(`${STRIPE_API_BASE}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Stripe POST ${path} failed (${res.status}): ${body.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

interface StripeCustomer {
  id: string;
  email?: string | null;
  metadata?: Record<string, string>;
}

interface StripeSubscription {
  id: string;
  status: string;
  current_period_end?: number;
  cancel_at_period_end?: boolean;
  items?: {
    data?: Array<{
      price?: { id?: string };
    }>;
  };
}

interface StripeCheckoutSession {
  id: string;
  url?: string | null;
  payment_status?: string;
  status?: string;
  client_reference_id?: string | null;
  customer?: string | null;
  metadata?: Record<string, string>;
}

async function findCustomer(
  secretKey: string,
  userId: string,
  email: string,
): Promise<StripeCustomer | null> {
  const safeUid = userId.replace(/[^a-zA-Z0-9_-]/g, "");
  if (safeUid) {
    const query = encodeURIComponent(`metadata['firebaseUid']:'${safeUid}'`);
    const searchRes = await stripeGet<{ data?: StripeCustomer[] }>(
      secretKey,
      `/customers/search?query=${query}&limit=1`,
    );
    if (searchRes.data?.[0]) return searchRes.data[0];
  }

  if (email) {
    const listRes = await stripeGet<{ data?: StripeCustomer[] }>(
      secretKey,
      `/customers?email=${encodeURIComponent(email)}&limit=1`,
    );
    if (listRes.data?.[0]) return listRes.data[0];
  }

  return null;
}

async function getOrCreateCustomer(
  secretKey: string,
  userId: string,
  email: string,
): Promise<StripeCustomer> {
  const existing = await findCustomer(secretKey, userId, email);
  if (existing) return existing;

  const form = new URLSearchParams();
  if (email) form.set("email", email);
  form.set("metadata[firebaseUid]", userId);
  return stripePostForm<StripeCustomer>(secretKey, "/customers", form);
}

function mapPriceToPlan(
  priceId: string | undefined,
  prices: ReturnType<typeof getStripeConfig>["prices"],
): BillingPlanId {
  if (!priceId) return "free";
  if (priceId === prices.pro_yearly) return "pro_yearly";
  if (priceId === prices.pro_monthly) return "pro_monthly";
  if (priceId === prices.lifetime_byok) return "lifetime_byok";
  return "pro_monthly";
}

export async function fetchStripeBillingStatus(params: {
  userId: string;
  email: string;
}): Promise<BillingStatus> {
  const cfg = getStripeConfig();
  const basePublic = getPublicBillingConfig();

  if (!cfg.secretKey) {
    return {
      ...basePublic,
      activePlan: "free",
      status: "free",
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      hasCustomer: false,
    };
  }

  const customer = await findCustomer(cfg.secretKey, params.userId, params.email);
  if (!customer) {
    return {
      ...basePublic,
      activePlan: "free",
      status: "free",
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      hasCustomer: false,
    };
  }

  const subs = await stripeGet<{ data?: StripeSubscription[] }>(
    cfg.secretKey,
    `/subscriptions?customer=${encodeURIComponent(customer.id)}&status=all&limit=5`,
  );

  const activeSub = subs.data?.find(
    (s) => s.status === "active" || s.status === "trialing" || s.status === "past_due",
  );
  if (activeSub) {
    const priceId = activeSub.items?.data?.[0]?.price?.id;
    return {
      ...basePublic,
      activePlan: mapPriceToPlan(priceId, cfg.prices),
      status:
        activeSub.status === "trialing"
          ? "trialing"
          : activeSub.status === "past_due"
            ? "past_due"
            : "active",
      currentPeriodEnd: activeSub.current_period_end
        ? new Date(activeSub.current_period_end * 1000).toISOString()
        : null,
      cancelAtPeriodEnd: Boolean(activeSub.cancel_at_period_end),
      hasCustomer: true,
    };
  }

  const sessions = await stripeGet<{ data?: StripeCheckoutSession[] }>(
    cfg.secretKey,
    `/checkout/sessions?customer=${encodeURIComponent(customer.id)}&limit=10`,
  );
  const paidLifetime = sessions.data?.find(
    (s) =>
      s.payment_status === "paid" &&
      s.metadata?.["plan"] === "lifetime_byok" &&
      (!s.client_reference_id || s.client_reference_id === params.userId),
  );
  if (paidLifetime) {
    return {
      ...basePublic,
      activePlan: "lifetime_byok",
      status: "active",
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      hasCustomer: true,
    };
  }

  return {
    ...basePublic,
    activePlan: "free",
    status: "free",
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    hasCustomer: true,
  };
}

export async function createCheckoutSessionForUser(params: {
  userId: string;
  email: string;
  plan: Exclude<BillingPlanId, "free">;
  returnOrigin: string;
}): Promise<{ url?: string; error?: string }> {
  const cfg = getStripeConfig();
  if (!cfg.secretKey) {
    return {
      error: "Pasarela Stripe pendiente de configuración en el servidor (falta STRIPE_SECRET_KEY).",
    };
  }

  const priceId = cfg.prices[params.plan];
  if (!priceId) {
    return {
      error: `Falta configurar el Price ID de Stripe para el plan ${params.plan}.`,
    };
  }

  const customer = await getOrCreateCustomer(cfg.secretKey, params.userId, params.email);
  const mode = params.plan === "lifetime_byok" ? "payment" : "subscription";
  const form = new URLSearchParams();
  form.set("customer", customer.id);
  form.set("client_reference_id", params.userId);
  form.set("mode", mode);
  form.set("line_items[0][price]", priceId);
  form.set("line_items[0][quantity]", "1");
  form.set("allow_promotion_codes", "true");
  form.set("metadata[firebaseUid]", params.userId);
  form.set("metadata[plan]", params.plan);
  form.set(
    "success_url",
    `${params.returnOrigin}/perfil?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
  );
  form.set("cancel_url", `${params.returnOrigin}/perfil?checkout=canceled`);

  const session = await stripePostForm<StripeCheckoutSession>(
    cfg.secretKey,
    "/checkout/sessions",
    form,
  );
  if (!session.url) {
    return { error: "Stripe no devolvió una URL de pago válida." };
  }
  return { url: session.url };
}

export async function verifyCheckoutSessionForUser(params: {
  userId: string;
  sessionId: string;
}): Promise<{ verified: boolean; plan?: BillingPlanId; error?: string }> {
  const cfg = getStripeConfig();
  if (!cfg.secretKey) {
    return { verified: false, error: "Stripe no está configurado en el servidor." };
  }

  const session = await stripeGet<StripeCheckoutSession>(
    cfg.secretKey,
    `/checkout/sessions/${encodeURIComponent(params.sessionId)}`,
  );

  const ownerMatch =
    session.client_reference_id === params.userId ||
    session.metadata?.["firebaseUid"] === params.userId;

  if (!ownerMatch) {
    return { verified: false, error: "Esta sesión de pago no pertenece a tu cuenta." };
  }

  if (session.payment_status !== "paid" && session.status !== "complete") {
    return { verified: false, error: "El pago aún no figura como completado en Stripe." };
  }

  const rawPlan = session.metadata?.["plan"];
  const plan: BillingPlanId =
    rawPlan === "pro_yearly" || rawPlan === "pro_monthly" || rawPlan === "lifetime_byok"
      ? rawPlan
      : "pro_monthly";

  return { verified: true, plan };
}

export async function createPortalSessionForUser(params: {
  userId: string;
  email: string;
  returnOrigin: string;
}): Promise<{ url?: string; error?: string }> {
  const cfg = getStripeConfig();
  if (!cfg.secretKey) {
    return { error: "Stripe no está configurado en el servidor." };
  }
  const customer = await findCustomer(cfg.secretKey, params.userId, params.email);
  if (!customer) {
    return { error: "Todavía no tienes una suscripción registrada en Stripe." };
  }

  const form = new URLSearchParams();
  form.set("customer", customer.id);
  form.set("return_url", `${params.returnOrigin}/perfil`);
  const portal = await stripePostForm<{ url?: string }>(
    cfg.secretKey,
    "/billing_portal/sessions",
    form,
  );
  if (!portal.url) {
    return { error: "No se pudo abrir el portal de facturación." };
  }
  return { url: portal.url };
}
