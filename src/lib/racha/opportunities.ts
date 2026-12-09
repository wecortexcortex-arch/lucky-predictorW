import { inferCategoryFromText, isMarketCategory } from "./categories";

export interface SearchSource {
  title: string;
  url: string;
  excerpts: string[];
  publish_date?: string | null;
}

export type OpportunityStatus = "upcoming" | "live" | "active_market";

export interface OpportunityItem {
  id: string;
  title: string;
  category: string;
  competitionOrMarket: string;
  scheduledAtText: string;
  playedAtIso: string | null;
  status: OpportunityStatus;
  statusLabel: string;
  summary: string;
  suggestedOptions: string[];
  sourceUrl: string;
  sourceTitle: string;
}

const NOISE_LINE_PATTERN =
  /^(twitter:|og:|article:|<!doctype|<html|<meta|anuncios\b|saltar al contenido|ver los partidos|canales por país|solo canales|copyright\b|política de privacidad|aceptar cookies)/i;

const FINISHED_CUE_PATTERN =
  /\b(finalizado|terminado|resultado final|marcador final|full[\s-]?time|match recap|final score|crónica del partido|post-match|venció|vencio|derrotó|derroto|goleó|goleo|empató|empato|se impuso|cayó ante|cayo ante|resultado de ayer)\b/i;

const GENERIC_AGENDA_PATTERN =
  /^(partidos (de )?(fútbol )?(de )?hoy|fútbol (en vivo )?hoy|agenda (y horarios|deportiva)|horarios y dónde ver|todos los deportes|calendario de partidos|dónde ver fútbol|resultados y partidos)/i;

const SPANISH_MONTHS: Record<string, number> = {
  ene: 0,
  enero: 0,
  feb: 1,
  febrero: 1,
  mar: 2,
  marzo: 2,
  abr: 3,
  abril: 3,
  may: 4,
  mayo: 4,
  jun: 5,
  junio: 5,
  jul: 6,
  julio: 6,
  ago: 7,
  agosto: 7,
  sep: 8,
  sept: 8,
  septiembre: 8,
  oct: 9,
  octubre: 9,
  nov: 10,
  noviembre: 10,
  dic: 11,
  diciembre: 11,
};

export function cleanWebSnippet(raw: string): string {
  if (!raw) return "";
  const withoutHtml = raw
    .replace(/<!DOCTYPE[^>]*>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");

  const withoutMeta = withoutHtml
    .replace(/\b(?:twitter|og|article):[a-z0-9_:-]+\s*:\s*\S+/gi, " ")
    .replace(/https?:\/\/\S+/g, (url) => (url.length > 60 ? "" : url))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/[*#_`~>|]+/g, " ");

  const cleanLines = withoutMeta
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length >= 3 && !NOISE_LINE_PATTERN.test(line));

  return cleanLines.join(" · ").replace(/\s+/g, " ").trim();
}

export function cleanSourceTitle(rawTitle: string): string {
  return rawTitle
    .replace(/\|[^|]*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isGenericAgendaTitle(title: string): boolean {
  const clean = title.trim();
  if (!clean || clean.length < 4) return true;
  return GENERIC_AGENDA_PATTERN.test(clean);
}

/**
 * Checks whether a match/event line refers to a past date or completed score.
 */
export function isPastOrFinishedMatchText(text: string, now: Date = new Date()): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;

  const hasLiveCue = /\b(en vivo|en juego|live|minuto|descanso|1er tiempo|2do tiempo)\b/i.test(
    trimmed,
  );
  if (FINISHED_CUE_PATTERN.test(trimmed) && !hasLiveCue) {
    return true;
  }

  // Detect explicit scorelines like "Real Madrid 2 - 1 Barça" or "Betis 1 - 0 Como" without mistaking HH:MM kickoff times
  const hasFinalScorePair =
    /\b[A-ZÁÉÍÓÚÑ][a-zA-ZÁÉÍÓÚÑáéíóúñ.\s]{2,24}\s+\d+\s*[-–]\s*\d+\s+[A-ZÁÉÍÓÚÑ][a-zA-ZÁÉÍÓÚÑáéíóúñ.\s]{2,24}/.test(
      trimmed,
    );
  if (hasFinalScorePair && !hasLiveCue) {
    return true;
  }

  const startOfTodayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  // Allow up to 14 hours behind UTC midnight for western timezones
  const cutoffMs = startOfTodayUtc - 14 * 60 * 60 * 1000;

  // Check DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = trimmed.match(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]) - 1;
    const year = Number(dmyMatch[3]);
    const parsedMs = Date.UTC(year, month, day);
    if (!Number.isNaN(parsedMs) && parsedMs < cutoffMs) {
      return true;
    }
  }

  // Check "7 de Dic" / "8 dic"
  const esDateMatch = trimmed
    .toLowerCase()
    .match(
      /\b(\d{1,2})\s+(?:de\s+)?(ene|enero|feb|febrero|mar|marzo|abr|abril|may|mayo|jun|junio|jul|julio|ago|agosto|sep|sept|septiembre|oct|octubre|nov|noviembre|dic|diciembre)\b/,
    );
  if (esDateMatch && esDateMatch[1] && esDateMatch[2]) {
    const day = Number(esDateMatch[1]);
    const month = SPANISH_MONTHS[esDateMatch[2]];
    if (month !== undefined) {
      let year = now.getUTCFullYear();
      // Handle December -> January wrap cleanly
      if (now.getUTCMonth() === 11 && month === 0) year += 1;
      const parsedMs = Date.UTC(year, month, day);
      if (parsedMs < cutoffMs) {
        return true;
      }
    }
  }

  return false;
}

function buildIsoForTodayTime(
  hour: number,
  minute: number,
  now: Date,
  timezoneOffsetMinutes = 0,
): string | null {
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const localNow = new Date(now.getTime() - timezoneOffsetMinutes * 60 * 1000);
  const utcMs =
    Date.UTC(
      localNow.getUTCFullYear(),
      localNow.getUTCMonth(),
      localNow.getUTCDate(),
      hour,
      minute,
      0,
    ) +
    timezoneOffsetMinutes * 60 * 1000;
  const candidate = new Date(utcMs);
  // If match kickoff already passed >3 hours ago, assume it's either finished or next day
  if (candidate.getTime() < now.getTime() - 3 * 60 * 60 * 1000) {
    return null;
  }
  return candidate.toISOString();
}

function parseClockTime(text: string): { hour: number; minute: number; label: string } | null {
  const ampm = text.match(/\b(\d{1,2}):(\d{2})\s*(a\.?m\.?|p\.?m\.?)\b/i);
  if (ampm && ampm[1] && ampm[2] && ampm[3]) {
    let hour = Number(ampm[1]);
    const minute = Number(ampm[2]);
    const period = ampm[3].toLowerCase().replace(/\./g, "");
    if (period === "pm" && hour < 12) hour += 12;
    if (period === "am" && hour === 12) hour = 0;
    return { hour, minute, label: `${String(hour).padStart(2, "0")}:${ampm[2]}` };
  }
  const h24 = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (h24 && h24[1] && h24[2]) {
    return {
      hour: Number(h24[1]),
      minute: Number(h24[2]),
      label: `${h24[1].padStart(2, "0")}:${h24[2]}`,
    };
  }
  return null;
}

const MARKET_TICKER_PATTERNS: Array<{
  pattern: RegExp;
  title: string;
  category: string;
  market: string;
}> = [
  { pattern: /\busdt\b/i, title: "USDT / USD", category: "Forex", market: "Divisas / Stablecoin" },
  { pattern: /\beur\/?usd\b/i, title: "EUR / USD", category: "Forex", market: "Mercado Forex" },
  { pattern: /\bgbp\/?usd\b/i, title: "GBP / USD", category: "Forex", market: "Mercado Forex" },
  { pattern: /\busd\/?jpy\b/i, title: "USD / JPY", category: "Forex", market: "Mercado Forex" },
  { pattern: /\busd\/?mxn\b/i, title: "USD / MXN", category: "Forex", market: "Mercado Forex" },
  {
    pattern: /\b(xau\/?usd|oro|gold)\b/i,
    title: "Oro (XAU/USD)",
    category: "Oro y materias primas",
    market: "Materias primas",
  },
  {
    pattern: /\b(wti|brent|petr[oó]leo)\b/i,
    title: "Petróleo (WTI/Brent)",
    category: "Oro y materias primas",
    market: "Energía",
  },
  {
    pattern: /\b(btc|bitcoin)\b/i,
    title: "Bitcoin (BTC/USD)",
    category: "Cripto",
    market: "Cripto",
  },
  {
    pattern: /\b(eth|ethereum)\b/i,
    title: "Ethereum (ETH/USD)",
    category: "Cripto",
    market: "Cripto",
  },
  { pattern: /\b(sol|solana)\b/i, title: "Solana (SOL/USD)", category: "Cripto", market: "Cripto" },
  {
    pattern: /\b(nvda|nvidia)\b/i,
    title: "NVIDIA (NVDA)",
    category: "Acciones",
    market: "Nasdaq",
  },
  {
    pattern: /\b(aapl|apple)\b/i,
    title: "Apple (AAPL)",
    category: "Acciones",
    market: "Nasdaq",
  },
  {
    pattern: /\b(tsla|tesla)\b/i,
    title: "Tesla (TSLA)",
    category: "Acciones",
    market: "Nasdaq",
  },
  {
    pattern: /\b(s&p\s*500|sp500|nasdaq)\b/i,
    title: "Índice S&P 500 / Nasdaq",
    category: "Acciones",
    market: "Bolsa EE. UU.",
  },
];

export function extractDeterministicOpportunities(
  sources: SearchSource[],
  requestedCategory: string,
  now: Date = new Date(),
  timezoneOffsetMinutes = 0,
): OpportunityItem[] {
  const results: OpportunityItem[] = [];
  const seenTitles = new Set<string>();
  const isAll = requestedCategory.toLowerCase() === "todas";
  const wantMarketOnly = !isAll && isMarketCategory(requestedCategory);

  const pushUnique = (item: OpportunityItem) => {
    const key = item.title.toLowerCase().replace(/\s+/g, " ").trim();
    if (!key || seenTitles.has(key) || isGenericAgendaTitle(item.title)) return;
    seenTitles.add(key);
    results.push(item);
  };

  for (const src of sources) {
    const cleanText = cleanWebSnippet(`${src.title}. ${src.excerpts.join(" ")}`);
    const targetCat = isAll
      ? inferCategoryFromText(`${src.title} ${cleanText}`, "Fútbol")
      : requestedCategory;
    const marketMode = wantMarketOnly || isMarketCategory(targetCat);

    if (marketMode) {
      for (const ticker of MARKET_TICKER_PATTERNS) {
        if (results.length >= 6) break;
        if (!ticker.pattern.test(cleanText)) continue;
        if (!isAll && requestedCategory.toLowerCase() !== ticker.category.toLowerCase()) continue;

        pushUnique({
          id: `det-mkt-${results.length + 1}`,
          title: ticker.title,
          category: isAll ? ticker.category : requestedCategory,
          competitionOrMarket: ticker.market,
          scheduledAtText: "Sesión activa hoy",
          playedAtIso: now.toISOString(),
          status: "active_market",
          statusLabel: "Mercado activo hoy",
          summary: cleanText.slice(0, 220),
          suggestedOptions: ["Sube", "Baja"],
          sourceUrl: src.url,
          sourceTitle: cleanSourceTitle(src.title),
        });
      }
      continue;
    }

    // Sports: scan cleaned excerpts for "Team A vs Team B" or "Team A - Team B"
    const segments = cleanText
      .split(/[·\n;|]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 6);

    for (let i = 0; i < segments.length; i++) {
      if (results.length >= 6) break;
      const seg = segments[i];
      if (!seg) continue;
      if (isPastOrFinishedMatchText(seg, now)) continue;

      const cleanedSeg = seg
        .replace(
          /\b(?:lunes|martes|miércoles|miercoles|jueves|viernes|sábado|sabado|domingo)\b/gi,
          " ",
        )
        .replace(/\b\d{1,2}[/-]\d{1,2}(?:[/-]20\d{2})?\b/g, " ")
        .replace(/\b\d{1,2}:\d{2}(?:\s*(?:a\.?m\.?|p\.?m\.?))?\b/gi, " ")
        .replace(/\b(próximo|proximo|hoy|mañana|en vivo|en juego|live|dónde ver)\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim();

      const vsMatch = cleanedSeg.match(
        /\b([A-ZÁÉÍÓÚÑ0-9][A-Za-zÁÉÍÓÚÑáéíóúñ0-9.'\s]{1,28}?)\s+(?:vs\.?|contra|v\/s)\s+([A-ZÁÉÍÓÚÑ0-9][A-Za-zÁÉÍÓÚÑáéíóúñ0-9.'\s]{1,28})\b/i,
      );
      if (!vsMatch || !vsMatch[1] || !vsMatch[2]) continue;

      const home = vsMatch[1].replace(/\s+/g, " ").trim();
      const away = vsMatch[2].replace(/\s+/g, " ").trim();
      if (
        home.length < 2 ||
        away.length < 2 ||
        /^(ver|hoy|partido|dónde|como|todos)$/i.test(home) ||
        /^(ver|hoy|champions|laliga|premier|liga)$/i.test(away)
      ) {
        continue;
      }

      const clock = parseClockTime(seg) ?? parseClockTime(segments[i + 1] ?? "");
      const isLive = /\b(en vivo|en juego|live)\b/i.test(seg);
      const playedAtIso = clock
        ? buildIsoForTodayTime(clock.hour, clock.minute, now, timezoneOffsetMinutes)
        : null;

      // If a time was parsed and already >3h in the past, skip!
      if (clock && !playedAtIso && !isLive) continue;

      const timeLabel = clock ? `Hoy ${clock.label}` : "Próximo";
      pushUnique({
        id: `det-sp-${results.length + 1}`,
        title: `${home} vs ${away}`,
        category: targetCat,
        competitionOrMarket: targetCat,
        scheduledAtText: isLive ? `En juego (${timeLabel})` : timeLabel,
        playedAtIso: playedAtIso ?? now.toISOString(),
        status: isLive ? "live" : "upcoming",
        statusLabel: isLive ? "En curso ahora" : `Por jugar · ${timeLabel}`,
        summary: seg.slice(0, 210),
        suggestedOptions: [`Gana ${home}`, "Empate", `Gana ${away}`],
        sourceUrl: src.url,
        sourceTitle: cleanSourceTitle(src.title),
      });
    }
  }

  return results.slice(0, 6);
}
