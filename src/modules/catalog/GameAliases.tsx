import { useEffect, useState } from "react";
import { sourceRequest } from "../../services/catalog/sourceApi";

export function GameAliases({ onChanged }: { onChanged: () => void }) {
  const [aliases, setAliases] = useState<{ alias: string; canonical: string }[]>([]);
  const [alias, setAlias] = useState("");
  const [canonical, setCanonical] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    sourceRequest("/aliases", { signal: controller.signal }).then(data => setAliases(data.aliases || []))
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, []);
  async function save(remove?: string) {
    setBusy(true);
    setError("");
    try {
      const result = await sourceRequest("/aliases", { method: "POST",
        body: JSON.stringify(remove ? { alias: remove, remove: true } : { alias, canonical }) });
      setAliases(result.aliases);
      onChanged();
      if (!remove) { setAlias(""); setCanonical(""); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر حفظ المرادف"); }
    finally { setBusy(false); }
  }
  return (
    <details className="rounded-lg border border-zinc-300 p-3 dark:border-zinc-700">
      <summary className="cursor-pointer text-sm font-bold">مرادفات أسماء الألعاب المعتمدة</summary>
      <p className="my-2 text-sm text-zinc-500">اعتمد أسماء لنفس اللعبة. المقارنة تراجع الباقة والمنطقة وطريقة الشحن بعد توحيد الاسم.</p>
      <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void save(); }}>
        <input aria-label="اسم اللعبة عند المورد" required maxLength={120} className="min-w-0 flex-1 rounded border bg-transparent p-2"
          value={alias} onChange={event => setAlias(event.target.value)} placeholder="اسم اللعبة عند المورد" />
        <input aria-label="اسم اللعبة الموحد" required maxLength={120} className="min-w-0 flex-1 rounded border bg-transparent p-2"
          value={canonical} onChange={event => setCanonical(event.target.value)} placeholder="الاسم الموحد" />
        <button disabled={busy} className="rounded border px-3 py-2">اعتماد المرادف</button>
      </form>
      <ul className="mt-2 space-y-1 text-sm">{aliases.map(item => <li key={item.alias} className="flex flex-wrap items-center gap-2">
        <span>{item.alias} ← {item.canonical}</span>
        <button disabled={busy} type="button" onClick={() => void save(item.alias)} className="text-rose-500">إلغاء الاعتماد</button>
      </li>)}</ul>
      {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}
    </details>
  );
}
