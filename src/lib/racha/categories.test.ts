import { describe, expect, it, beforeEach } from "vitest";
import {
  addCustomCategory,
  getStoredCustomCategories,
  inferCategoryFromText,
  isMarketCategory,
  mergeAllCategories,
  removeCustomCategory,
} from "./categories";

describe("Categorías y detección de mercados", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("identifica categorías financieras y de trading", () => {
    expect(isMarketCategory("Forex")).toBe(true);
    expect(isMarketCategory("Acciones")).toBe(true);
    expect(isMarketCategory("Oro y materias primas")).toBe(true);
    expect(isMarketCategory("Fútbol")).toBe(false);
  });

  it("infiere la categoría correcta a partir de consultas de divisas, oro, acciones o deportes", () => {
    expect(inferCategoryFromText("USDT/USD sube hoy")).toBe("Forex");
    expect(inferCategoryFromText("Oro XAU baja esta sesión")).toBe("Oro y materias primas");
    expect(inferCategoryFromText("Acciones NVDA Nasdaq")).toBe("Acciones");
    expect(inferCategoryFromText("Real Madrid vs Barcelona Champions")).toBe("Fútbol");
  });

  it("permite registrar y eliminar categorías personalizadas sin duplicar", () => {
    addCustomCategory("Índices", "user-1");
    addCustomCategory("índices", "user-1");
    addCustomCategory("Todas", "user-1");
    expect(getStoredCustomCategories("user-1")).toEqual(["Índices"]);

    const merged = mergeAllCategories(getStoredCustomCategories("user-1"), [
      { category: "Materias" },
    ]);
    expect(merged).toContain("Forex");
    expect(merged).toContain("Índices");
    expect(merged).toContain("Materias");

    removeCustomCategory("Índices", "user-1");
    expect(getStoredCustomCategories("user-1")).toEqual([]);
  });
});
