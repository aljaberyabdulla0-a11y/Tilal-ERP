// ============================================================
// بنك معلومات المشاريع (sql/247) — الأنواع والمنطق الصافي.
//
// المكوّنات العميلة تستورد هذا الملف، فلا عميل خادم هنا (القراءات في project-knowledge-server.ts).
// ============================================================

// الأقسام بترتيب عرضها — نفس قائمة القيد pk_section في 247
export const KB_SECTIONS = [
  "نظرة عامة",
  "الموقع",
  "الوحدات والمساحات",
  "الأسعار",
  "خطط الدفع",
  "التسليم والإنجاز",
  "الخدمات والمميزات",
  "الملكية والوثائق",
  "أسئلة شائعة",
  "أخرى",
] as const;
export type KbSection = (typeof KB_SECTIONS)[number];

export const KB_SECTION_ICONS: Record<KbSection, string> = {
  "نظرة عامة": "info",
  "الموقع": "location_on",
  "الوحدات والمساحات": "square_foot",
  "الأسعار": "sell",
  "خطط الدفع": "calendar_month",
  "التسليم والإنجاز": "construction",
  "الخدمات والمميزات": "pool",
  "الملكية والوثائق": "description",
  "أسئلة شائعة": "help",
  "أخرى": "more_horiz",
};

export type KbEntry = {
  id: string;
  project_id: string | null;
  section: KbSection;
  title: string;
  content: string;
  link_url: string | null;
  for_agent: boolean;
  is_active: boolean;
  sort_order: number;
  updated_at: string;
};

export type KbUnit = {
  unit_type: string;
  status: string;
  space_m2: number | null;
  built_area_m2: number | null;
  land_area_m2: number | null;
  rooms: number | null;
  price: number | null;
};

export type UnitTypeSummary = {
  type: string;
  total: number;
  available: number;
  areaMin: number | null;
  areaMax: number | null;
  roomsMin: number | null;
  roomsMax: number | null;
  priceFrom: number | null;
};

// ملخّص الوحدات لكل نوع — نفس قاعدة project_kb_units_text في 247: الموقوفة لا تُحسب، والمساحة والغرف
// والسعر من المتاحة إن وُجدت (وإلا المساحة من الكل). العدد للموظف وحده؛ الوكيل لا يذكر أعداداً.
export function summarizeUnitTypes(units: KbUnit[]): UnitTypeSummary[] {
  const by = new Map<string, KbUnit[]>();
  for (const u of units) {
    if (u.status === "موقوفة") continue;
    by.set(u.unit_type, [...(by.get(u.unit_type) ?? []), u]);
  }
  const range = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
    return v.length ? [Math.min(...v), Math.max(...v)] : [null, null];
  };
  const area = (u: KbUnit) => u.space_m2 ?? u.built_area_m2 ?? u.land_area_m2;

  return Array.from(by.entries())
    .map(([type, list]) => {
      const avail = list.filter((u) => u.status === "متاحة");
      const basis = avail.length ? avail : list;
      const [areaMin, areaMax] = range(basis.map(area));
      const [roomsMin, roomsMax] = range(avail.map((u) => u.rooms));
      const [priceFrom] = range(avail.map((u) => (u.price && u.price > 0 ? u.price : null)));
      return { type, total: list.length, available: avail.length, areaMin, areaMax, roomsMin, roomsMax, priceFrom };
    })
    .sort((a, b) => a.type.localeCompare(b.type, "ar"));
}

export function formatRange(min: number | null, max: number | null, unit = ""): string | null {
  if (min === null || max === null) return null;
  const f = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return min === max ? `${f(min)}${unit}` : `${f(min)}–${f(max)}${unit}`;
}

// المدخلات مجمّعة بالقسم بترتيب KB_SECTIONS ثم sort_order ثم العنوان
export function groupBySection(entries: KbEntry[]): { section: KbSection; entries: KbEntry[] }[] {
  return KB_SECTIONS.map((section) => ({
    section,
    entries: entries
      .filter((e) => e.section === section)
      .sort((a, b) => a.sort_order - b.sort_order || a.title.localeCompare(b.title, "ar")),
  })).filter((g) => g.entries.length > 0);
}

// بحث بسيط بلا حساسية للتشكيل والهمزات والتاء المربوطة — يكفي لبنك بمئات المدخلات
export function normalizeArabic(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ً-ْـ]/g, "") // التشكيل والتطويل
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchesQuery(e: Pick<KbEntry, "title" | "content" | "section">, q: string): boolean {
  const n = normalizeArabic(q);
  if (!n) return true;
  const hay = normalizeArabic(`${e.section} ${e.title} ${e.content}`);
  return n.split(" ").every((w) => hay.includes(w));
}

// رسالة مفهومة من أخطاء القاعدة (RLS والقيود)
export function kbDbMessage(error: { message?: string; code?: string } | null): string {
  if (!error) return "";
  const m = error.message ?? "";
  if (error.code === "42501" || m.includes("row-level security")) return "لا صلاحية لك لتعديل معلومات هذا المشروع.";
  if (m.includes("pk_title")) return "العنوان مطلوب (حتى 120 حرفاً).";
  if (m.includes("pk_content")) return "النصّ مطلوب (حتى 4000 حرف).";
  if (m.includes("pk_link")) return "الرابط يجب أن يبدأ بـ https://";
  if (m.includes("pk_section")) return "قسم غير معروف.";
  return m || "تعذّر الحفظ.";
}
