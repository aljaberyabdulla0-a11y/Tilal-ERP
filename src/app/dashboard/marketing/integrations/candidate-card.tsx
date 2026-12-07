import { Badge, Card } from "@/components/marketing/ui";
import RecordForm, { type FieldSpec } from "@/components/marketing/record-form";
import RpcForm from "@/components/marketing/rpc-form";
import TokenCheck from "./token-check";
import { isoShort, metaEpoch, scopesView, tokenStateView, type TokenStatus } from "@/lib/meta-candidate";

// ============================================================
// The Meta candidate integration (sql/246): a second Meta integration for the same page, used to test a new
// token without touching the current integration.
//
// What this card does NOT have, on purpose (and the database forbids it anyway): an activate button, a switch
// button, «اشترك الصفحة بالليدات» (a POST to Meta), and «زامن الآن». The token is entered through a password
// field straight to mkt_set_integration_secret (Vault), and is never shown again. Saving it sends nothing to Meta.
// «فحص الرمز» is the only request, a GET to debug_token, and only when pressed.
// ============================================================

export type CandidateRow = {
  id: string; name: string; page_ref: string | null; ig_ref: string | null; is_active: boolean; created_at: string;
};

const editFields: FieldSpec[] = [
  { name: "name", label: "الاسم", required: true },
  { name: "page_ref", label: "معرّف صفحة فيسبوك", ltr: true, required: true },
  { name: "ig_ref", label: "معرّف حساب Instagram", ltr: true },
];

export default function CandidateCard({ candidates, statuses, pageNames, manager, defaults }: {
  candidates: CandidateRow[];
  statuses: Map<string, TokenStatus | null>;
  pageNames: Map<string, string>;
  manager: boolean;
  defaults: Record<string, string>;
}) {
  return (
    <Card title="تكامل Meta المرشّح (Candidate)">
      <p className="mb-3 text-xs text-gray-600">
        تكامل ثانٍ للصفحة نفسها لاختبار رمز جديد. <b>معطّل دائماً</b>: لا يستخدمه الـAgent ولا استقبال الليدات، والتكامل الحالي يبقى
        فعّالاً بلا تغيير. التفعيل أو التبديل خطوة منفصلة بموافقة — لا زرّ لها هنا.
      </p>

      {manager && candidates.length === 0 && (
        <RpcForm fn="mkt_create_candidate_integration" openLabel="تكامل مرشّح جديد" submitLabel="حفظ التكامل" initial={defaults}
          fields={[
            { name: "p_name", label: "اسم التكامل", required: true },
            { name: "p_page_ref", label: "معرّف صفحة فيسبوك", ltr: true, required: true, hint: "يُنشأ معطّلاً — حالة التحقّق «غير مفحوص»" },
            { name: "p_ig_ref", label: "معرّف حساب Instagram", ltr: true },
          ]} />
      )}
      {candidates.length === 0 && !manager && <p className="text-sm text-gray-500">لا تكامل مرشّح.</p>}

      <div className="flex flex-col gap-4">
        {candidates.map((c) => {
          const st = statuses.get(c.id) ?? null;
          const view = tokenStateView(st);
          const sc = scopesView(st);
          const saved = st?.token_saved === true;
          return (
            <div key={c.id} className="rounded-lg border border-gray-200 p-3">
              <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
                <Item k="الاسم">{c.name}</Item>
                <Item k="الصفحة">{(c.page_ref && pageNames.get(c.page_ref)) ?? "—"}</Item>
                <Item k="Facebook Page ID"><span dir="ltr" className="font-mono text-xs">{c.page_ref ?? "—"}</span></Item>
                <Item k="Instagram Account ID"><span dir="ltr" className="font-mono text-xs">{c.ig_ref ?? "—"}</span></Item>
                <Item k="الحالة"><Badge>{c.is_active ? "فعّال" : "معطّل"}</Badge></Item>
                <Item k="حالة التحقّق"><span className={`rounded-full px-2 py-0.5 text-xs font-medium ${view.tone}`}>{view.label}</span></Item>
                <Item k="الرمز">{saved ? <>محفوظ في Vault <span dir="ltr" className="text-xs text-gray-500">{isoShort(st?.token_saved_at)}</span></> : <span className="text-amber-700">غير مضبوط</span>}</Item>
                <Item k="تاريخ الإنشاء"><span dir="ltr" className="text-xs">{isoShort(c.created_at)}</span></Item>
                <Item k="آخر فحص"><span dir="ltr" className="text-xs">{isoShort(st?.checked_at)}</span></Item>
                <div className="sm:col-span-3">
                  <dt className="text-xs text-gray-500">صلاحيات الرمز</dt>
                  <dd>
                    {!sc.checked ? <span className="text-gray-600">غير مفحوصة</span> : (
                      <span className="flex flex-col gap-1">
                        <span dir="ltr" className="font-mono text-xs">{sc.scopes.join(", ") || "—"}</span>
                        {sc.missingMessaging.length > 0 &&
                          <span className="text-xs text-red-700">ينقصها للرسائل (الـAgent سيتوقّف لو استُخدم): <span dir="ltr">{sc.missingMessaging.join(", ")}</span></span>}
                        {sc.missingLeads.length > 0 &&
                          <span className="text-xs text-amber-700">ينقصها لليدات: <span dir="ltr">{sc.missingLeads.join(", ")}</span></span>}
                        <span className="text-xs text-gray-500">
                          النوع <span dir="ltr">{st?.type ?? "—"}</span> · التطبيق <span dir="ltr">{st?.application ?? st?.app_id ?? "—"}</span>
                          {" · "}الصفحة {st?.page_matches === false ? <b className="text-red-700">لا تطابق</b> : "مطابقة"}
                          {" · "}انتهاء الرمز {metaEpoch(st?.expires_at)} · انتهاء الوصول للبيانات {metaEpoch(st?.data_access_expires_at)}
                        </span>
                      </span>
                    )}
                    {st?.error && <span className="block text-xs text-red-700">{st.error}{st.error_code ? ` (${st.error_code})` : ""}</span>}
                  </dd>
                </div>
              </dl>

              {manager && (
                <div className="mt-3 flex flex-wrap items-start gap-2">
                  <RecordForm table="mkt_integrations" id={c.id} initial={c} fields={editFields}
                    openLabel="تعديل البيانات" openIcon="edit" title={`تعديل: ${c.name}`} />
                  <RpcForm fn="mkt_set_integration_secret" fixed={{ p_integration: c.id }} compact
                    openLabel={saved ? "إدخال رمز جديد (يستبدل الحالي)" : "إدخال رمز"} submitLabel="احفظ في Vault"
                    fields={[{ name: "p_secret", label: "Access Token", required: true, ltr: true, secret: true,
                      hint: "يُحفظ مشفّراً في Vault ولا يُعرض بعدها. الحفظ لا يرسل شيئاً إلى Meta، وحالة التحقّق تعود «غير مفحوص»." }]} />
                  <TokenCheck integrationId={c.id} disabled={!saved || st?.state === "قيد الفحص"} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function Item({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-gray-500">{k}</dt>
      <dd>{children}</dd>
    </div>
  );
}
