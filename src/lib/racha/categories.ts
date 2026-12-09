export const DEFAULT_CATEGORIES = [
  "Fútbol",
  "Baloncesto",
  "Tenis",
  "Forex",
  "Acciones",
  "Cripto",
  "Oro y materias primas",
  "Otro deporte",
  "Apuesta",
  "Decisión personal",
] as const;

const CUSTOM_CATEGORIES_PREFIX = "racha_custom_categories_v1_";

function storageKey(userId?: string | null) {
  return `${CUSTOM_CATEGORIES_PREFIX}${userId || "guest"}`;
}

export function normalizeCategoryName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").slice(0, 60);
}

export function isMarketCategory(category: string): boolean {
  return /forex|divisa|accion|stock|bolsa|cripto|crypto|oro|gold|plata|materia|commodity|trading|usdt|mercado|indice|índice|futuros/i.test(
    category,
  );
}

export function inferCategoryFromText(text: string, fallback = "Fútbol"): string {
  const value = text.toLowerCase();
  if (/\b(forex|eur\/usd|gbp\/usd|usd\/jpy|usdt|usd|divisa|tasa de cambio|pip)\b/.test(value)) {
    return "Forex";
  }
  if (/\b(oro|xau|gold|plata|xag|petróleo|oil|wti|brent|cobre|materias primas)\b/.test(value)) {
    return "Oro y materias primas";
  }
  if (
    /\b(acciones|stock|nasdaq|s&p|sp500|dow jones|nyse|aapl|nvda|tsla|msft|amzn|bolsa)\b/.test(
      value,
    )
  ) {
    return "Acciones";
  }
  if (/\b(bitcoin|btc|ethereum|eth|solana|sol|cripto|crypto|binance|altcoin)\b/.test(value)) {
    return "Cripto";
  }
  if (/\b(nba|euroleague|baloncesto|basket|acb|wnba)\b/.test(value)) {
    return "Baloncesto";
  }
  if (/\b(atp|wta|tenis|tennis|grand slam|wimbledon|roland garros)\b/.test(value)) {
    return "Tenis";
  }
  if (/\b(fútbol|futbol|laliga|champions|premier|liga|mundial|fc|cf|copa)\b/.test(value)) {
    return "Fútbol";
  }
  return fallback;
}

export function getStoredCustomCategories(userId?: string | null): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => (typeof item === "string" ? normalizeCategoryName(item) : ""))
      .filter((item) => item.length > 0 && item.toLowerCase() !== "todas");
  } catch {
    return [];
  }
}

function saveCustomCategories(categories: string[], userId?: string | null) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(categories));
  } catch {
    // ignore storage quota errors
  }
}

export function addCustomCategory(rawName: string, userId?: string | null): string[] {
  const clean = normalizeCategoryName(rawName);
  if (!clean || clean.toLowerCase() === "todas") {
    return getStoredCustomCategories(userId);
  }
  const existing = getStoredCustomCategories(userId);
  const alreadyDefault = DEFAULT_CATEGORIES.some((c) => c.toLowerCase() === clean.toLowerCase());
  const alreadyCustom = existing.some((c) => c.toLowerCase() === clean.toLowerCase());
  if (alreadyDefault || alreadyCustom) {
    return existing;
  }
  const next = [...existing, clean];
  saveCustomCategories(next, userId);
  return next;
}

export function removeCustomCategory(name: string, userId?: string | null): string[] {
  const existing = getStoredCustomCategories(userId);
  const next = existing.filter((c) => c.toLowerCase() !== name.trim().toLowerCase());
  saveCustomCategories(next, userId);
  return next;
}

export function mergeAllCategories(
  customCategories: string[],
  records: Array<{ category: string }> = [],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const pushUnique = (cat: string) => {
    const clean = normalizeCategoryName(cat);
    if (!clean || clean.toLowerCase() === "todas") return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(clean);
  };

  for (const cat of DEFAULT_CATEGORIES) pushUnique(cat);
  for (const cat of customCategories) pushUnique(cat);
  for (const r of records) pushUnique(r.category);

  return result;
}
