import { describe, expect, it } from "vitest";
import {
  cleanWebSnippet,
  extractDeterministicOpportunities,
  isGenericAgendaTitle,
  isPastOrFinishedMatchText,
} from "./opportunities";

describe("opportunities utilities", () => {
  it("strips html, twitter meta tags, and markdown clutter from snippets", () => {
    const raw = `
      twitter:url: sportingnews.com/mx/futbol
      <!DOCTYPE html>
      [Saltar al contenido principal](#main-content)
      Anuncios
      Real Madrid vs Manchester City · 15:00 · Champions League
    `;
    const clean = cleanWebSnippet(raw);
    expect(clean).not.toContain("<!DOCTYPE");
    expect(clean).not.toContain("twitter:url");
    expect(clean).not.toContain("Saltar al contenido");
    expect(clean).toContain("Real Madrid vs Manchester City");
  });

  it("rejects past dates and finished scores while keeping upcoming matches", () => {
    const now = new Date("2026-12-09T20:00:00Z");
    expect(isPastOrFinishedMatchText("Martes 08/12/2026 Villarreal vs Sabah", now)).toBe(true);
    expect(isPastOrFinishedMatchText("Los Rockets vencieron a los Soles 7 de Dic", now)).toBe(true);
    expect(isPastOrFinishedMatchText("Arsenal 2 - 0 Monaco", now)).toBe(true);
    expect(isPastOrFinishedMatchText("Miércoles 09/12/2026 Betis vs Como 15:00", now)).toBe(false);
  });

  it("identifies generic agenda page titles", () => {
    expect(isGenericAgendaTitle("Partidos de fútbol hoy")).toBe(true);
    expect(isGenericAgendaTitle("Todos los deportes")).toBe(true);
    expect(isGenericAgendaTitle("Real Betis vs Como")).toBe(false);
  });

  it("extracts upcoming matches and market opportunities cleanly", () => {
    const now = new Date("2026-12-09T14:00:00Z");
    const sports = extractDeterministicOpportunities(
      [
        {
          title: "Fútbol hoy",
          url: "https://example.com/agenda",
          excerpts: [
            "Martes 08/12/2026 Villarreal vs Sabah 11:45 · Miércoles 09/12/2026 Real Betis vs Como 18:00 Próximo",
          ],
        },
      ],
      "Fútbol",
      now,
      0,
    );
    expect(sports).toHaveLength(1);
    expect(sports[0]?.title).toBe("Real Betis vs Como");
    expect(sports[0]?.suggestedOptions).toEqual(["Gana Real Betis", "Empate", "Gana Como"]);

    const markets = extractDeterministicOpportunities(
      [
        {
          title: "Cotización Oro hoy",
          url: "https://example.com/oro",
          excerpts: ["El oro XAU/USD busca dirección antes de datos de inflación hoy."],
        },
      ],
      "Oro y materias primas",
      now,
      0,
    );
    expect(markets).toHaveLength(1);
    expect(markets[0]?.title).toBe("Oro (XAU/USD)");
    expect(markets[0]?.suggestedOptions).toEqual(["Sube", "Baja"]);
  });
});
