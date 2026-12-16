import { supabase } from "../../lib/supabase";
export async function sourceRequest(path: string, options: RequestInit = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("سجّل الدخول أولًا.");
  const result = await fetch(`/api/sources${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.access_token}`,
    },
    cache: "no-store",
  });
  const rawText = await result.text();
  let data: any = null;
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    const fallbackMessage =
      result.status === 502 || result.status === 504
        ? "السيرفر استغرق وقتًا أطول من المتوقع للرد. العملية قد تكون مستمرة في الخلفية؛ أعد التحميل بعد لحظات."
        : `استجابة غير صالحة من السيرفر (HTTP ${result.status}).`;
    throw new Error(fallbackMessage);
  }
  if (!result.ok)
    throw Object.assign(new Error(data?.error || "تعذر إتمام الطلب."), { review: data?.review, logs: data?.logs });
  return data;
}
