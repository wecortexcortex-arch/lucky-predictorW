export interface Result {
  outcome: string;
  played_at: string;
  odds?: number | undefined;
  stake?: number | undefined;
  tipster?: string | undefined;
}

export interface FinancialSummary {
  settledWithOdds: number;
  totalStaked: number;
  netProfit: number;
  roiPercent: number | null;
  averageOdds: number | null;
  pendingRisk: number;
}

export interface TipsterAuditRow {
  name: string;
  total: number;
  settled: number;
  wins: number;
  losses: number;
  pending: number;
  rate: number;
  confidence: [number, number] | null;
  settledWithOdds: number;
  totalStaked: number;
  netProfit: number;
  roiPercent: number | null;
  averageOdds: number | null;
  verdict: "profitable" | "losing" | "small_sample" | "no_odds";
}

function wilsonBounds(wins: number, n: number): [number, number] | null {
  if (!n) return null;
  const p = wins / n;
  const z = 1.96;
  const den = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / den;
  const margin = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / den;
  return [
    Math.max(0, Math.round((center - margin) * 100)),
    Math.min(100, Math.round((center + margin) * 100)),
  ];
}

export function calculateFinancials(rows: Result[]): FinancialSummary {
  let settledWithOdds = 0;
  let totalStaked = 0;
  let netProfit = 0;
  let oddsSum = 0;
  let pendingRisk = 0;

  for (const row of rows) {
    const validStake =
      typeof row.stake === "number" && Number.isFinite(row.stake) && row.stake >= 0.01
        ? row.stake
        : null;
    const validOdds =
      typeof row.odds === "number" && Number.isFinite(row.odds) && row.odds >= 1.01
        ? row.odds
        : null;

    if (row.outcome === "pending") {
      if (validStake !== null) {
        pendingRisk += validStake;
      } else if (validOdds !== null) {
        pendingRisk += 1;
      }
      continue;
    }

    if (row.outcome !== "win" && row.outcome !== "loss") continue;
    if (validOdds === null) continue;

    const unitStake = validStake ?? 1;
    settledWithOdds++;
    totalStaked += unitStake;
    oddsSum += validOdds;
    if (row.outcome === "win") {
      netProfit += unitStake * (validOdds - 1);
    } else {
      netProfit -= unitStake;
    }
  }

  const roundedStaked = Math.round(totalStaked * 100) / 100;
  const roundedProfit = Math.round(netProfit * 100) / 100;
  const roundedPending = Math.round(pendingRisk * 100) / 100;

  return {
    settledWithOdds,
    totalStaked: roundedStaked,
    netProfit: roundedProfit,
    roiPercent: totalStaked > 0 ? Math.round((netProfit / totalStaked) * 1000) / 10 : null,
    averageOdds: settledWithOdds > 0 ? Math.round((oddsSum / settledWithOdds) * 100) / 100 : null,
    pendingRisk: roundedPending,
  };
}

export function calculateStats(rows: Result[]) {
  const ordered = [...rows].sort((a, b) => a.played_at.localeCompare(b.played_at));
  const settled = ordered.filter((r) => r.outcome === "win" || r.outcome === "loss");
  const wins = settled.filter((r) => r.outcome === "win").length;
  const losses = settled.length - wins;
  let best = 0,
    run = 0,
    failures = 0;
  const intervals: number[] = [];
  const evolution = settled.map((row, i) => {
    if (row.outcome === "win") {
      run++;
      intervals.push(failures);
      failures = 0;
    } else {
      run = 0;
      failures++;
    }
    best = Math.max(best, run);
    return {
      index: i + 1,
      rate: Math.round(
        (settled.slice(0, i + 1).filter((r) => r.outcome === "win").length / (i + 1)) * 100,
      ),
      date: row.played_at,
    };
  });
  const last = settled.at(-1)?.outcome;
  let current = 0;
  for (let i = settled.length - 1; i >= 0; i--) {
    if (settled[i]?.outcome !== last) break;
    current++;
  }
  const n = settled.length,
    p = n ? wins / n : 0;

  return {
    wins,
    losses,
    pending: rows.length - n,
    total: rows.length,
    rate: n ? Math.round(p * 100) : 0,
    best,
    current,
    currentOutcome: last,
    failuresPerWin: wins ? losses / wins : null,
    averageGap: intervals.length ? intervals.reduce((a, b) => a + b, 0) / intervals.length : null,
    evolution,
    settled,
    confidence: wilsonBounds(wins, n),
    financials: calculateFinancials(rows),
  };
}

export function calculateTipsterAudit(rows: Result[]): TipsterAuditRow[] {
  const groups = new Map<string, Result[]>();
  for (const row of rows) {
    const label = row.tipster?.trim() || "Propio";
    const bucket = groups.get(label);
    if (bucket) {
      bucket.push(row);
    } else {
      groups.set(label, [row]);
    }
  }

  const audit: TipsterAuditRow[] = [];
  for (const [name, items] of groups.entries()) {
    const settled = items.filter((r) => r.outcome === "win" || r.outcome === "loss");
    const wins = settled.filter((r) => r.outcome === "win").length;
    const losses = settled.length - wins;
    const fin = calculateFinancials(items);
    let verdict: TipsterAuditRow["verdict"] = "no_odds";
    if (fin.settledWithOdds > 0 && fin.roiPercent !== null) {
      if (fin.settledWithOdds < 5) {
        verdict = "small_sample";
      } else {
        verdict = fin.netProfit >= 0 ? "profitable" : "losing";
      }
    } else if (settled.length > 0 && settled.length < 5) {
      verdict = "small_sample";
    }

    audit.push({
      name,
      total: items.length,
      settled: settled.length,
      wins,
      losses,
      pending: items.length - settled.length,
      rate: settled.length ? Math.round((wins / settled.length) * 100) : 0,
      confidence: wilsonBounds(wins, settled.length),
      settledWithOdds: fin.settledWithOdds,
      totalStaked: fin.totalStaked,
      netProfit: fin.netProfit,
      roiPercent: fin.roiPercent,
      averageOdds: fin.averageOdds,
      verdict,
    });
  }

  return audit.sort((a, b) => {
    if (a.roiPercent !== null && b.roiPercent !== null) {
      return b.netProfit - a.netProfit;
    }
    if (a.roiPercent !== null) return -1;
    if (b.roiPercent !== null) return 1;
    return b.settled - a.settled || b.total - a.total;
  });
}
