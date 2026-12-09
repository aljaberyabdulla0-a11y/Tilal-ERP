import { describe, expect, it } from "vitest";
import {
  KB_SECTIONS,
  formatRange,
  groupBySection,
  kbDbMessage,
  matchesQuery,
  normalizeArabic,
  summarizeUnitTypes,
  type KbEntry,
  type KbUnit,
} from "./project-knowledge";

const u = (p: Partial<KbUnit>): KbUnit => ({
  unit_type: "شقة", status: "متاحة", space_m2: null, built_area_m2: null, land_area_m2: null, rooms: null, price: null, ...p,
});

describe("summarizeUnitTypes — نفس قاعدة project_kb_units_text (247)", () => {
  it("المتاحة تحدّد المساحة والغرف والسعر؛ الموقوفة لا تُحسب؛ النوع النافد يأخذ مساحته من الكل", () => {
    const s = summarizeUnitTypes([
      u({ space_m2: 120, rooms: 2, price: 100_000_000 }),
      u({ space_m2: 150, rooms: 3, price: 90_000_000 }),
      u({ space_m2: 200, rooms: 4, price: 50_000_000, status: "مباعة" }),
      u({ unit_type: "دار", land_area_m2: 300, status: "مباعة" }),
      u({ unit_type: "محل", space_m2: 40, status: "موقوفة" }),
    ]);
    expect(s).toEqual([
      { type: "دار", total: 1, available: 0, areaMin: 300, areaMax: 300, roomsMin: null, roomsMax: null, priceFrom: null },
      { type: "شقة", total: 3, available: 2, areaMin: 120, areaMax: 150, roomsMin: 2, roomsMax: 3, priceFrom: 90_000_000 },
    ]);
  });

  it("السعر صفر أو فارغ لا يصير «يبدأ من 0»", () => {
    expect(summarizeUnitTypes([u({ price: 0 }), u({ price: null })])[0].priceFrom).toBeNull();
  });
});

describe("formatRange", () => {
  it("قيمة واحدة، نطاق، وفارغ", () => {
    expect(formatRange(120, 120, " م²")).toBe("120 م²");
    expect(formatRange(120, 1500, " م²")).toBe("120–1,500 م²");
    expect(formatRange(null, null)).toBeNull();
  });
});

describe("groupBySection", () => {
  it("بترتيب الأقسام ثم sort_order، والأقسام الفارغة لا تظهر", () => {
    const e = (section: KbEntry["section"], title: string, sort_order: number): KbEntry => ({
      id: title, project_id: null, section, title, content: "x", link_url: null, for_agent: true, is_active: true, sort_order, updated_at: "",
    });
    const g = groupBySection([e("أخرى", "z", 1), e("الموقع", "b", 20), e("الموقع", "a", 10), e("نظرة عامة", "o", 5)]);
    expect(g.map((x) => x.section)).toEqual(["نظرة عامة", "الموقع", "أخرى"]);
    expect(g[1].entries.map((x) => x.title)).toEqual(["a", "b"]);
  });

  it("قائمة الأقسام تطابق قيد pk_section في sql/247", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync("sql/247_project_knowledge.sql", "utf8");
    const m = sql.match(/constraint pk_section check \(section in \(([\s\S]*?)\)\)/);
    const fromSql = Array.from((m?.[1] ?? "").matchAll(/'([^']+)'/g), (x) => x[1]);
    expect(fromSql).toEqual([...KB_SECTIONS]);
  });
});

describe("البحث", () => {
  it("بلا حساسية للهمزات والتاء المربوطة والتشكيل، وكل الكلمات مطلوبة", () => {
    expect(normalizeArabic("الأقساط الشهرية")).toBe("الاقساط الشهريه");
    const e = { section: "خطط الدفع" as const, title: "تقسيط", content: "دفعة أولى 20% وأقساط شهرية" };
    expect(matchesQuery(e, "اقساط شهريه")).toBe(true);
    expect(matchesQuery(e, "اقساط سنوية")).toBe(false);
    expect(matchesQuery(e, "  ")).toBe(true);
  });
});

describe("kbDbMessage", () => {
  it("يترجم RLS والقيود", () => {
    expect(kbDbMessage({ code: "42501", message: "new row violates row-level security policy" })).toContain("لا صلاحية");
    expect(kbDbMessage({ message: 'violates check constraint "pk_link"' })).toContain("https://");
  });
});
