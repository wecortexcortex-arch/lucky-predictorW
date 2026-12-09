import { describe, it, expect } from "vitest";
import { calculateStats, calculateTipsterAudit } from "./statistics";
const rows = (outcomes: string[]) =>
  outcomes.map((outcome, i) => ({
    outcome,
    played_at: `2026-12-${String(i + 1).padStart(2, "0")}`,
  }));
describe("Estadísticas de resultados", () => {
  it("cuenta aciertos y fallos sin incluir pendientes en la precisión", () => {
    const s = calculateStats(rows(["win", "loss", "win", "pending"]));
    expect(s.wins).toBe(2);
    expect(s.losses).toBe(1);
    expect(s.pending).toBe(1);
    expect(s.rate).toBe(67);
  });
  it("calcula cuántos fallos hay por acierto", () => {
    expect(calculateStats(rows(["loss", "loss", "win", "loss", "win"])).failuresPerWin).toBe(1.5);
  });
  it("calcula los fallos anteriores a cada acierto en orden de fecha", () => {
    expect(calculateStats(rows(["loss", "loss", "win", "loss", "win", "loss"])).averageGap).toBe(
      1.5,
    );
  });
  it("calcula la racha actual y la mejor racha", () => {
    const s = calculateStats(rows(["win", "win", "loss", "loss", "pending"]));
    expect(s.best).toBe(2);
    expect(s.current).toBe(2);
    expect(s.currentOutcome).toBe("loss");
  });
  it("no inventa un intervalo si no hay aciertos", () => {
    expect(calculateStats(rows(["loss"])).averageGap).toBeNull();
    expect(calculateStats([]).confidence).toBeNull();
  });
  it("calcula ROI, beneficio neto y riesgo pendiente sin contaminar con pendientes", () => {
    const s = calculateStats([
      { outcome: "win", played_at: "2026-12-01", odds: 2.0, stake: 2, tipster: "Propio" },
      { outcome: "loss", played_at: "2026-12-02", odds: 1.8, stake: 1, tipster: "Propio" },
      { outcome: "pending", played_at: "2026-12-03", odds: 3.0, stake: 5, tipster: "Propio" },
    ]);
    expect(s.financials.totalStaked).toBe(3);
    expect(s.financials.netProfit).toBe(1);
    expect(s.financials.roiPercent).toBe(33.3);
    expect(s.financials.pendingRisk).toBe(5);
  });
  it("audita tipsters por separado e identifica quién genera pérdidas", () => {
    const audit = calculateTipsterAudit([
      { outcome: "win", played_at: "2026-12-01", odds: 2.0, stake: 1, tipster: "Canal Alpha" },
      { outcome: "win", played_at: "2026-12-02", odds: 2.2, stake: 1, tipster: "Canal Alpha" },
      { outcome: "win", played_at: "2026-12-03", odds: 1.9, stake: 1, tipster: "Canal Alpha" },
      { outcome: "win", played_at: "2026-12-04", odds: 2.1, stake: 1, tipster: "Canal Alpha" },
      { outcome: "win", played_at: "2026-12-05", odds: 1.8, stake: 1, tipster: "Canal Alpha" },
      { outcome: "loss", played_at: "2026-12-01", odds: 1.5, stake: 2, tipster: "Vendehumos VIP" },
      { outcome: "loss", played_at: "2026-12-02", odds: 1.5, stake: 2, tipster: "Vendehumos VIP" },
      { outcome: "loss", played_at: "2026-12-03", odds: 1.5, stake: 2, tipster: "Vendehumos VIP" },
      { outcome: "loss", played_at: "2026-12-04", odds: 1.5, stake: 2, tipster: "Vendehumos VIP" },
      { outcome: "win", played_at: "2026-12-05", odds: 1.5, stake: 2, tipster: "Vendehumos VIP" },
    ]);
    expect(audit).toHaveLength(2);
    expect(audit[0]?.name).toBe("Canal Alpha");
    expect(audit[0]?.verdict).toBe("profitable");
    expect(audit[0]?.netProfit).toBe(5);
    expect(audit[1]?.name).toBe("Vendehumos VIP");
    expect(audit[1]?.verdict).toBe("losing");
    expect(audit[1]?.netProfit).toBe(-7);
  });
});
