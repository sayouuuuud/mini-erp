import { useEffect, useState } from "react";
import { sourceRequest } from "../../services/catalog/sourceApi";

type Settings = { enabled: boolean; hasKey: boolean; model: string; limit: number; used: number; lastUsed?: string; lastTest?: string };

export function CatalogAiSettings() {
  const [settings, setSettings] = useState<Settings>({ enabled: false, hasKey: false, model: "", limit: 20, used: 0 });
  const [key, setKey] = useState("");
  const [models, setModels] = useState<{ name: string; label: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const inputClass = "w-full rounded-lg border border-zinc-300 bg-white p-2 text-sm dark:border-zinc-700 dark:bg-zinc-900";

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await action(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "تعذر إتمام الطلب"); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    void perform(async () => {
      const data = await sourceRequest("/ai");
      if (data.settings) setSettings(data.settings);
    });
  }, []);
  async function save(deleteKey = false) {
    const data = await sourceRequest("/ai", { method: "POST", body: JSON.stringify({
      enabled: settings.enabled, model: settings.model, limit: settings.limit,
      ...(key && { key }), deleteKey,
    }) });
    setSettings(data.settings);
    setKey("");
  }
  const actions: { label: string; run: () => Promise<void> }[] = [
    { label: "حفظ", run: async () => { await save(); setMessage("تم الحفظ"); } },
    { label: "تحميل النماذج", run: async () => {
      await save();
      const data = await sourceRequest("/ai/models");
      setModels(data.models);
    } },
    { label: "اختبار الاتصال", run: async () => {
      await save();
      const data = await sourceRequest("/ai/test", { method: "POST" });
      setSettings(data.settings);
      setMessage("نجح الاتصال بالنموذج");
    } },
    { label: "حذف المفتاح", run: async () => { await save(true); setMessage("تم حذف المفتاح"); } },
  ];
  return (
    <section className="space-y-4 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800" dir="rtl">
      <h2 className="font-bold">Gemini لتنظيم كتالوج الموردين</h2>
      <p className="text-sm text-zinc-500">اقتراح ربط الحقول من الإعدادات المتقدمة للمورد. راجع الاقتراح واحفظه لتستخدمه المزامنة.</p>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={settings.enabled} onChange={event => setSettings({ ...settings, enabled: event.target.checked })} />
        تفعيل المساعدة
      </label>
      <label className="block text-sm">مفتاح Google AI Studio
        <input className={inputClass} type="password" autoComplete="off" value={key}
          placeholder={settings.hasKey ? "يوجد مفتاح محفوظ — اكتب مفتاحًا لتغييره" : "أدخل المفتاح"}
          onChange={event => setKey(event.target.value)} />
      </label>
      <label className="block text-sm">النموذج
        <input className={inputClass} list="catalog-ai-models" value={settings.model}
          onChange={event => setSettings({ ...settings, model: event.target.value })} />
        <datalist id="catalog-ai-models">{models.map(model => <option key={model.name} value={model.name}>{model.label}</option>)}</datalist>
      </label>
      <label className="block text-sm">حد التحليلات اليومي
        <input className={inputClass} type="number" min={1} max={500} value={settings.limit}
          onChange={event => setSettings({ ...settings, limit: Number(event.target.value) })} />
      </label>
      <div className="flex flex-wrap gap-2">
        {actions.map(action => (
          <button key={action.label} type="button" disabled={busy} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50"
            onClick={() => void perform(action.run)}>{action.label}</button>
        ))}
      </div>
      <p className="text-sm">استهلاك اليوم {settings.used} من {settings.limit}</p>
      {settings.lastUsed && <p className="text-xs">آخر استخدام {new Date(settings.lastUsed).toLocaleString("ar-EG")}</p>}
      {message && <p role="status" className="text-sm">{message}</p>}
    </section>
  );
}
